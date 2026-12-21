import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.mjs';

const code = 'a4d815a2a19c6d924b94a21e0e0b7288';
const query = (n) => ({
  alias: 'Coda ' + n, organization: 'esempio', project: 'Progetto QA',
  id: '01234567-abcd-4123-a112-' + String(n).padStart(12, '0')
});
const privateMessage = (id) => ({
  message: { chat: { id, type: 'private' }, from: { id }, text: '/start ' + code }
});

// Le sole dipendenze simulate sono le due API esterne e la memoria KV.
function setup(t, count = 2) {
  const queries = Array.from({ length: count }, (_, i) => query(i + 1));
  const db = new Map(), messages = [], reads = [], writes = [];
  const env = {
    AZURE_PAT: 'PAT_di_esempio', TELEGRAM_TOKEN: '4321:token_di_esempio',
    QUERIES: JSON.stringify(queries), PAIR_CODE: code,
    STATE: {
      async get(k, type) {
        return !db.has(k) ? null : type === 'json' ? JSON.parse(db.get(k)) : db.get(k);
      },
      async put(k, v) { db.set(k, v); writes.push(k); }
    }
  };
  const rig = {
    env, db, queries, reads, messages, writes, updates: [privateMessage(123)],
    response: { ok: true, result: { message_id: 1 } }, calls: [],
    async run(...rows) {
      rig.rows = rows;
      return worker.scheduled({ cron: '0,30 * * * *' }, env, {});
    }
  };
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    rig.calls.push({ url, init });
    if (url.hostname === 'api.telegram.org') {
      if (url.pathname.endsWith('/getUpdates')) return Response.json({ok: true, result: rig.updates});
      if (!url.pathname.endsWith('/sendMessage')) throw new Error('Metodo inatteso');
      messages.push(JSON.parse(init.body));
      if (rig.response instanceof Error) throw rig.response;
      return Response.json(rig.response);
    }
    const index = queries.findIndex(q => url.pathname.endsWith(q.id));
    if (url.hostname !== 'dev.azure.com' || index < 0) throw new Error('URL inatteso');
    reads.push(index);
    const row = rig.rows[index];
    if (row instanceof Response) return row;
    if (row instanceof Error) throw row;
    if (!Array.isArray(row)) return Response.json(row);
    return Response.json({queryType:'flat', workItems:row.map(id => ({ id, title:'Riservato' }))});
  });
  return rig;
}

test('solo cron, abbinamento privato e prima lettura senza notifiche', async t => {
  const s = setup(t);
  assert.equal(worker.fetch, undefined);
  await s.run([42], []);
  assert.deepEqual(s.reads, [0,1]);
  assert.equal(s.messages.length, 0);
  assert.equal(Number(s.db.get('telegram-chat')), 123);
  assert.ok(s.db.has('snapshots'));
  assert.doesNotMatch(s.db.get('snapshots'), /Riservato|PAT_di_esempio|Progetto|token_di_esempio/);
  delete s.env.PAIR_CODE;
  s.updates = [privateMessage(456)];
  await s.run([42], [84]);
  assert.equal(s.messages[0].chat_id, 123);
  assert.equal(s.calls.filter(c=>c.url.pathname.endsWith('/getUpdates')).length, 1);
});

test('la chat di gruppo e chi scrive senza codice non possono abbinarsi', async t => {
  const s = setup(t);
  const group = privateMessage(789);
  group.message.chat.type = 'group';
  const stranger = privateMessage(456);
  stranger.message.text = '/start';
  s.updates = [group, stranger];
  await assert.rejects(s.run([], []), /abbinamento/i);
  assert.equal(s.db.size, 0);
  assert.equal(s.reads.length, 0);
  s.updates.push(privateMessage(123));
  await s.run([], []);
  assert.equal(Number(s.db.get('telegram-chat')), 123);
});

test('nessuna scelta arbitraria se il codice appare in due chat', async t => {
  const s = setup(t);
  s.updates.push(privateMessage(234));
  await assert.rejects(s.run([], []), /abbinamento/i);
  assert.equal(s.db.size, 0);
});

test('riordino, duplicati e uscite non notificano, il rientro sì', async t => {
  const s = setup(t, 1);
  await s.run([32,23]);
  const writes = s.writes.length;
  await s.run([23,32,32]);
  assert.equal(s.writes.length, writes);
  await s.run([]);
  assert.equal(s.messages.length, 0);
  await s.run([32,32]);
  await s.run([32]);
  assert.equal(s.messages.length, 1);
  assert.equal(s.messages[0].text.match(/#32/g).length, 1);
  assert.doesNotMatch(s.messages[0].text, /#23/);
});

test('un riepilogo per controllo, confronto indipendente per query', async t => {
  const s = setup(t);
  await s.run([23,42], [51]);
  await s.run([23,42,61], [42,51,61]);
  assert.equal(s.messages.length, 1);
  const m = s.messages[0];
  assert.equal(m.protect_content, true);
  assert.equal(m.link_preview_options.is_disabled, true);
  assert.match(m.text, /Coda 1[\s\S]*#61[\s\S]*Coda 2/);
  assert.equal(m.text.match(/#61/g).length, 2);
  assert.equal(m.text.match(/#42/g).length, 1);
  assert.doesNotMatch(m.text, /#23|#51|Riservato|esempio|dev\.azure|Progetto/);
});

test('aggiungere una query e cambiare alias non ripresenta ticket vecchi', async t => {
  const s = setup(t);
  s.env.QUERIES = JSON.stringify([query(1)]);
  await s.run([1]);
  s.env.QUERIES = JSON.stringify([query(2), {...query(1),alias:'Urgenti'}]);
  await s.run([1,2], [3]);
  assert.deepEqual(s.messages.length, 1);
  assert.match(s.messages[0].text, /Urgenti[\s\S]*#2/);
  assert.doesNotMatch(s.messages[0].text, /#1|#3/);
});

test('Azure in errore non azzera un elenco né impedisce gli avvisi delle altre query', async t => {
  const s = setup(t);
  await s.run([15], []);
  await assert.rejects(s.run(new Response('errore', {status:401}), [65]), /401/);
  await s.run([15,16], [65]);
  assert.equal(s.messages.length, 2);
  assert.match(s.messages[0].text, /#65/);
  assert.match(s.messages[1].text, /#16/);
  assert.doesNotMatch(s.messages[1].text, /#15|#65/);
});

test('risposte non valide, query gerarchiche o ID anomali lasciano intatto lo stato', async t => {
  const s = setup(t, 1);
  await s.run([77]);
  for (const bad of [{queryType:'tree', workItemRelations:[]}, {queryType:'flat'}, [0], ['2'], new Response('HTML')]) {
    await assert.rejects(s.run(bad));
  }
  await s.run([77]);
  assert.equal(s.messages.length, 0);
});

test('dopo un rifiuto Telegram ritenta gli ingressi ancora presenti', async t => {
  const s = setup(t, 1);
  await s.run([]);
  s.response = {ok:false, description:s.env.TELEGRAM_TOKEN};
  await assert.rejects(s.run([46]), /Telegram/);
  s.response = {ok:true, result:{message_id:7}};
  await s.run([46]);
  await s.run([46]);
  assert.equal(s.messages.length, 2);
  assert.equal(s.messages[0].text, s.messages[1].text);
});

test('solo host previsti via HTTPS, PAT esclusivo a DevOps, nessun redirect', async t => {
  const s = setup(t, 1);
  await s.run([]);
  await s.run([7]);
  assert.equal(s.calls.length, 4);
  for (const {url,init} of s.calls) {
    assert.equal(url.protocol,'https:');
    assert.equal(init.redirect, 'manual');
    const headers = new Headers(init.headers);
    if (url.hostname === 'dev.azure.com') {
      assert.equal(url.pathname, '/esempio/Progetto%20QA/_apis/wit/wiql/' + query(1).id);
      assert.equal(url.searchParams.get('api-version'),'7.1');
      assert.equal(headers.get('Authorization'), 'Basic ' + btoa(':' + s.env.AZURE_PAT));
    } else {
      assert.equal(url.hostname,'api.telegram.org');
      assert.equal(init.method,'POST');
      assert.ok(url.pathname.startsWith('/bot' + s.env.TELEGRAM_TOKEN + '/'));
      assert.equal(headers.has('Authorization'),false);
    }
  }
});

test('un redirect di Azure viene respinto senza seguire la destinazione', async t => {
  const s = setup(t, 1);
  await s.run([]);
  await assert.rejects(s.run(Response.redirect('https://invalid.example/',302)), /302/);
  assert.equal(s.calls.length, 3);
  assert.equal(s.messages.length, 0);
});

test('gli errori di rete non mostrano token o risposte private', async t => {
  const s = setup(t, 1);
  await s.run([]);
  s.response = new Error('URL privata ' + s.env.TELEGRAM_TOKEN);
  for (const input of [[7], new Error(s.env.AZURE_PAT)]) {
    await assert.rejects(s.run(input), error => !/privata|esempio/.test(error.stack));
  }
});

test('configurazione errata o duplicata bloccata prima delle chiamate', async t => {
  const s = setup(t);
  const bad = [{project:'..'}, {organization:'a/b'}, {id:'xyz'}, {alias:'http://evil.test'}];
  for (const list of [[],[query(1),query(1)], ...bad.map(o=>[{...query(1),...o}])]) {
    s.env.QUERIES = JSON.stringify(list);
    await assert.rejects(s.run([], []), /QUERIES/);
  }
  assert.equal(s.calls.length, 0);
});

test('un riepilogo ampio resta entro il limite Telegram e include tutte le query', async t => {
  const s = setup(t, 40);
  await s.run(...s.queries.map(()=>[]));
  await s.run(...s.queries.map(()=>Array.from({length:90}, (_,i)=>10981000+i)));
  assert.equal(s.messages.length,1);
  assert.ok(s.messages[0].text.length <= 4096);
  assert.match(s.messages[0].text, /Coda 40/);
  assert.match(s.messages[0].text, /90/);
});
