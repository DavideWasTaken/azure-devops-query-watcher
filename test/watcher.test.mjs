import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.mjs';

const code = 'a4d815a2a19c6d924b94a21e0e0b7288';
const query = (n) => ({
  alias: 'Coda ' + n, organization: 'esempio', project: 'Progetto QA',
  id: '01234567-abcd-4123-a112-' + String(n).padStart(12, '0')
});
const privateMessage = (id, text = '/start ' + code, update_id = 1) => ({
  update_id, message: { chat: { id, type: 'private' }, from: { id }, text }
});

// Esegue le stesse istruzioni SQL del Worker con un database SQLite in memoria.
function setup(t, count = 2) {
  const queries = Array.from({ length: count }, (_, i) => query(i + 1));
  const db = new DatabaseSync(':memory:'), messages = [], reads = [], batches = [];
  t.after(() => db.close());
  function prepare(sql, args = []) {
    const statement = db.prepare(sql);
    return {
      bind: (...values) => prepare(sql, values),
      first: async () => statement.get(...args) ?? null,
      run: async () => {
        if (rig.failSave && /UPDATE watcher SET data/i.test(sql)) throw new Error('D1 write failed');
        return {meta: statement.run(...args)};
      }
    };
  }
  const env = {
    AZURE_PAT: 'PAT_di_esempio', TELEGRAM_TOKEN: '4321:token_di_esempio',
    QUERIES: JSON.stringify(queries), PAIR_CODE: code, BOT_LANGUAGE: 'it',
    DB: {prepare}
  };
  const rig = {
    env, db, queries, reads, messages, batches, updates: [privateMessage(123)],
    next: Date.parse('2026-03-01T09:00:00Z'),
    state() {return JSON.parse(db.prepare('SELECT data FROM watcher').get().data);},
    response: { ok: true, result: { message_id: 1 } }, calls: [], tickets: {}, images: {}, uploads: [],
    async run(...rows) {
      rig.rows = rows;
      const time = rig.next;
      rig.next += 1800000;
      return rig.tick(time);
    },
    async tick(time, delay = 0) {
      rig.now = time + delay;
      return worker.scheduled({ cron: '* * * * *', scheduledTime: time }, env, {});
    }
  };
  t.mock.method(Date, 'now', () => rig.now);
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input);
    rig.calls.push({ url, init });
    if (url.hostname === 'api.telegram.org') {
      if (url.pathname.endsWith('/getUpdates')) {
        if (rig.pollError) throw new Error('poll error');
        const updates = rig.updates;
        rig.updates = [];
        return Response.json({ok: true, result: updates});
      }
      const method = url.pathname.split('/').at(-1);
      if (init.body instanceof FormData) {
        const form = Object.fromEntries(init.body);
        rig.uploads.push({method, form});
        messages.push({method, text: form.caption});
        const refused = rig.refuse?.[method];
        if (refused) return refused < 500 ? Response.json({ok: false}, {status: refused}) : new Response('', {status: refused});
        return Response.json({ok: true, result: {}});
      }
      if (method !== 'sendMessage') throw new Error('Metodo inatteso');
      messages.push(JSON.parse(init.body));
      if (rig.pick) return rig.pick(messages.at(-1));
      if (rig.failAfterSend) rig.failSave = true;
      if (rig.response instanceof Error) throw rig.response;
      if (rig.response instanceof Response) return rig.response;
      return Response.json(rig.response);
    }
    if (url.pathname.endsWith('/workitemsbatch')) {
      batches.push({url,init});
      return rig.titles ?? Response.json({value:[]});
    }
    const item = /^\/esempio\/_apis\/wit\/(workitems|attachments)\/([^/]+)$/i.exec(url.pathname);
    if (url.hostname === 'dev.azure.com' && item) {
      const value = item[1] === 'workitems' ? rig.tickets[item[2]] : rig.images[item[2]];
      if (value instanceof Error) throw value;
      if (value instanceof Response) return value.clone();
      if (value === undefined) return new Response('', {status: 404});
      return item[1] === 'workitems' ? Response.json({id: Number(item[2]), fields: value}) : new Response(value);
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
  assert.equal(s.state().chat, 123);
  assert.ok(s.state().snapshots);
  assert.doesNotMatch(JSON.stringify(s.state()), /Riservato|PAT_di_esempio|Progetto|token_di_esempio/);
  delete s.env.PAIR_CODE;
  s.updates = [privateMessage(456)];
  await s.run([42], [84]);
  assert.equal(s.messages[0].chat_id, 123);
  assert.equal(s.calls.filter(c=>c.url.pathname.endsWith('/getUpdates')).length, 2);
});

test('la chat di gruppo e chi scrive senza codice non possono abbinarsi', async t => {
  const s = setup(t);
  const group = privateMessage(789);
  group.message.chat.type = 'group';
  const stranger = privateMessage(456);
  stranger.message.text = '/start';
  s.updates = [group, stranger];
  await s.run([], []);
  assert.ok(!s.state().chat);
  assert.equal(s.reads.length, 0);
  s.updates.push(privateMessage(123, '/start ' + code, 2));
  await s.run([], []);
  assert.equal(s.state().chat, 123);
});

test('nessuna scelta arbitraria se il codice appare in due chat', async t => {
  const s = setup(t);
  s.updates.push(privateMessage(234, '/start ' + code, 2));
  await s.run([], []);
  assert.ok(!s.state().chat);
});

test('abbinamento e /status nello stesso minuto, ignora richieste precedenti ed estranee', async t => {
  const s = setup(t,1);
  s.updates = [
    privateMessage(123,'/check',1),
    privateMessage(123,'/start ' + code,2),
    privateMessage(456,'/check',3),
    privateMessage(123,'/status',4)
  ];
  await s.run([3]);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/Stato/);
  assert.doesNotMatch(s.messages[0].text,/Controllo completato|#3/);
  assert.equal(s.messages[0].chat_id,123);
  assert.equal(s.state().offset,5);
});

test('rifiuta il pairing ambiguo anche se seguono comandi nel batch', async t => {
  const s=setup(t,1);
  s.updates.push(privateMessage(123,'/status',2),privateMessage(321,'/start '+code,3));
  await s.run([]);
  assert.equal(s.messages.length,0);
  assert.equal(s.reads.length,0);
  assert.equal(s.state().chat,undefined);
});

test('riordino, duplicati e uscite non notificano, il rientro sì', async t => {
  const s = setup(t, 1);
  await s.run([32,23]);
  await s.run([23,32,32]);
  assert.deepEqual(new Set(s.state().snapshots[query(1).id]), new Set([23,32]));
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
    assert.deepEqual(s.state().snapshots[query(1).id],[77]);
  }
  await s.run([77]);
  assert.equal(s.messages.length, 2);
  assert.match(s.messages[0].text,/Coda 1/);
  assert.match(s.messages[1].text,/ripristin/i);
  assert.doesNotMatch(JSON.stringify(s.messages),/#77|PAT/);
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
  assert.equal(s.calls.length, 5);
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
  assert.equal(s.calls.length, 4); // Due polling e due letture, nessun invio al primo errore.
  assert.ok(s.calls.every(c=>c.url.hostname!=='invalid.example'));
  assert.equal(s.messages.length, 0);
  s.updates=[privateMessage(123,'/status',2)];
  await s.tick(at('09:30')+1000);
  assert.match(s.messages[0].text, /HTTP 302/);
  assert.doesNotMatch(s.messages[0].text, /PAT|invalid\.example/);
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

const at = (hhmm) => Date.parse('2026-03-01T' + hhmm + ':00Z');

const httpFailure = (status,headers={}) => new Response('dettagli privati', {
  status, headers:{'Content-Type':'text/html', ...headers}
});

test('riprove selettive: 503 HTML poi rete, recupero silenzioso e confronto con gli ID precedenti', async t=>{
  const s=setup(t,3);
  await s.run([3],[5],[]);
  await assert.rejects(s.run([3,4],httpFailure(503),[]),/503/);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/#4/);
  assert.doesNotMatch(s.messages[0].text,/PAT|Coda 2|503|negato/);
  await s.tick(at('09:30')+2000);
  assert.equal(s.reads.length,6);
  s.rows[1]=new Error('dettagli privati');
  await assert.rejects(s.tick(at('09:31')));
  assert.equal(s.state().lastSuccess,at('09:00'));
  s.rows[1]=[5,6];
  await s.tick(at('09:32'));
  assert.deepEqual(s.reads,[0,1,2,0,1,2,1,1]);
  assert.equal(s.messages.length,2);
  assert.match(s.messages[1].text,/#6/);
  assert.doesNotMatch(s.messages[1].text,/#5|ripristin|PAT/i);
  assert.equal(s.state().lastSuccess,at('09:32'));
  assert.equal(s.state().errors,0);
  await s.tick(at('09:33'));
  assert.equal(s.reads.length,8);
});

for (const [status,cause] of [
  [503,/temporane/i],[429,/limit/i],[403,/permess/i],[404,/trovata|accessibile/i],
  [302,/reindirizz/i],[203,/inattesa|accesso/i],[200,/inattesa|HTML/i],[0,/rete|timeout/i]
]) {
  test('diagnosi per query senza falso allarme PAT · '+(status||'rete'),async t=>{
    const s=setup(t,2);
    await s.run([4],[9]);
    const unavailable=status?httpFailure(status):new Error('dettagli privati');
    await assert.rejects(s.run([4],unavailable));
    await assert.rejects(s.tick(at('09:31')));
    assert.equal(s.messages.length,0);
    await assert.rejects(s.tick(at('09:32')));
    assert.equal(s.messages.length,1);
    const msg=s.messages[0].text;
    assert.match(msg,cause);
    assert.match(msg,/Coda 2/);
    assert.match(msg,/3 tentativi/i);
    if (status) assert.match(msg,new RegExp('HTTP '+status+'\\b'));
    assert.doesNotMatch(msg,/Coda 1|PAT|01234567|dettagli privati|esempio/);
    assert.doesNotMatch(JSON.stringify(s.state()),/dettagli privati|PAT_di_esempio/);
    await s.tick(at('09:33'));
    assert.equal(s.reads.length,6);
    await s.run([4],[9,10]);
    const restored=s.messages[1].text;
    assert.match(restored,/ripristin/i);
    assert.match(restored,/Coda 2/);
    assert.match(restored,/#10/);
    assert.doesNotMatch(restored,/#9/);
    await s.run([4],[9,10]);
    assert.equal(s.messages.length,2);
  });
}

test('/check e /status mostrano le riprove, 429 rispetta Retry-After anche con controllo forzato',async t=>{
  const s=setup(t,2);
  await s.run([5],[3]);
  s.updates=[cmd('/check',2),cmd('/status',3)];
  s.rows[0]=httpFailure(429,{'Retry-After':'150'});
  await assert.rejects(s.tick(at('09:28')),/429/);
  let text=s.messages.map(m=>m.text).join('\n');
  assert.match(text,/1\/2 query riuscite/);
  assert.match(text,/Coda 1/);
  assert.match(text,/HTTP 429/);
  assert.match(text,/1\/3/);
  s.rows[0]=[5];
  s.updates=[cmd('/check',4)];
  await s.tick(at('09:29'));
  assert.doesNotMatch(s.messages.at(-1).text,/2\/2 query riuscite/);
  await s.tick(at('09:30'));
  assert.deepEqual(s.reads,[0,1,0,1,1,1]);
  assert.equal(s.state().lastSuccess,at('09:00'));
  await s.tick(at('09:31'));
  assert.deepEqual(s.reads,[0,1,0,1,1,1,0]);
  assert.equal(s.state().lastSuccess,at('09:31'));
  assert.equal(s.messages.length,2);
});

test('Retry-After in secondi decorre dalla risposta, anche se il cron è partito in ritardo',async t=>{
  const s=setup(t,1);
  await s.run([]);
  s.rows[0]=httpFailure(429,{'Retry-After':'60'});
  await assert.rejects(s.tick(at('09:30'),40000),/429/);
  s.rows[0]=[1];
  await s.tick(at('09:31'));
  assert.deepEqual(s.reads,[0,0]);
  await s.tick(at('09:32'));
  assert.deepEqual(s.reads,[0,0,0]);
  assert.match(s.messages[0].text,/#1/);
});

test('Retry-After in formato HTTP-date e riprove indipendenti non nascondono gli errori sospesi',async t=>{
  const s=setup(t,2);
  await s.run([1],[2]);
  const wait=new Date(at('09:34')).toUTCString();
  await assert.rejects(s.run(httpFailure(503,{'Retry-After':wait}),httpFailure(403)));
  s.rows[1]=[2,3];
  await s.tick(at('09:31'));
  assert.deepEqual(s.reads,[0,1,0,1,1]);
  assert.match(s.messages[0].text,/#3/);
  assert.equal(s.state().lastSuccess,at('09:00'));
  assert.equal(s.state().errors,1);
  s.updates=[cmd('/status',2)];
  await s.tick(at('09:32'));
  assert.match(s.messages[1].text,/Coda 1.*HTTP 503.*1\/3/);
  assert.doesNotMatch(s.messages[1].text,/Coda 2|403|PAT/);
  s.rows[0]=[1,4];
  await s.tick(at('09:34'));
  assert.deepEqual(s.reads,[0,1,0,1,1,0]);
  assert.match(s.messages[2].text,/#4/);
  assert.doesNotMatch(s.messages[2].text,/#1|ripristin/);
  assert.equal(s.state().lastSuccess,at('09:34'));
});

test('un 503 HTML durante /add viene spiegato subito senza creare una query o riprovare',async t=>{
  const s=setup(t,1);
  s.env.QUERIES='{"organization":"esempio"}';
  s.updates.push(cmd('/add Bug '+link(1),2));
  await s.run(httpFailure(503));
  await s.tick(at('09:01'));
  assert.deepEqual(s.reads,[0]);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/non aggiunta.*temporaneo.*HTTP 503/);
  assert.doesNotMatch(s.messages[0].text,/PAT|dettagli privati/);
  assert.equal(s.state().errors,0);
});

test('la rimozione interrompe le riprove e non annuncia un falso ripristino',async t=>{
  const s=setup(t,1);
  s.env.QUERIES='{"organization":"esempio"}';
  s.updates.push(cmd('/add Bug '+link(1),2));
  await s.run([1]);
  await assert.rejects(s.run(httpFailure(503)));
  await assert.rejects(s.tick(at('09:31')));
  s.updates=[cmd('/remove Bug',3),cmd('/status',4)];
  await s.tick(at('09:32'));
  assert.equal(s.reads.length,3);
  assert.match(s.messages.at(-1).text,/interrotto/);
  assert.doesNotMatch(s.messages.at(-1).text,/ripristin|503|3 tentativi/i);
  assert.equal(s.state().errors,0);
  s.updates=[cmd('/add Bug '+link(1),5)];
  s.rows[0]=[8];
  await s.tick(at('09:33'));
  assert.doesNotMatch(s.messages.at(-1).text,/ripristin|#8/i);
});

test('se Telegram rifiuta l’allarme, nessun ripristino orfano al controllo successivo',async t=>{
  const s=setup(t,1);
  await s.run([]);
  await assert.rejects(s.run(httpFailure(503)));
  await assert.rejects(s.tick(at('09:31')));
  s.response={ok:false};
  await assert.rejects(s.tick(at('09:32')),/Telegram/);
  assert.equal(s.messages.length,1);
  s.response={ok:true};
  await s.run([7]);
  assert.match(s.messages.at(-1).text,/#7/);
  assert.doesNotMatch(s.messages.at(-1).text,/ripristin/i);
});

test('consegna incerta di un allarme, nessun duplicato e ripristino comprensibile da solo',async t=>{
  const s=setup(t,1);
  await s.run([]);
  await assert.rejects(s.run(httpFailure(503)));
  await assert.rejects(s.tick(at('09:31')));
  s.response=new Error('timeout');
  await assert.rejects(s.tick(at('09:32')),/Telegram/);
  s.response={ok:true};
  await assert.rejects(s.run(httpFailure(503)),/503/);
  assert.equal(s.messages.length,1);
  await s.run([]);
  assert.match(s.messages[1].text,/ripristin.*3 (errori|tentativi)/i);
  assert.match(s.messages[1].text,/Coda 1/);
  assert.equal(s.state().uncertainAt,at('09:32'));
});

test('40 query: diagnosi, ripristino, stato e lista rispettano i limiti Telegram',async t=>{
  const s=setup(t,40);
  s.queries.forEach((q,i)=>q.alias='𐐀'.repeat(30)+String(i).padStart(2,'0'));
  s.env.QUERIES=JSON.stringify(s.queries);
  await s.run(...s.queries.map(()=>[]));
  await assert.rejects(s.run(...s.queries.map((q,i)=>httpFailure([503,401,403,302,429,404,400,203][i%8]))));
  await assert.rejects(s.tick(at('09:31')));
  s.updates=[cmd('/status',2),cmd('/list',3)];
  await assert.rejects(s.tick(at('09:32')));
  assert.ok(s.messages.every(m=>m.text.length<=4096&&m.text.isWellFormed()));
  const warnings=s.messages.map(m=>m.text).join('\n');
  assert.match(warnings,/3 tentativi/);
  s.messages.length=0;
  await s.run(...s.queries.map((q,i)=>[1000000+i]));
  const restored=s.messages.map(m=>m.text).join('\n');
  assert.match(restored,/ripristin/i);
  for(const [i,q] of s.queries.entries()){
    assert.ok(warnings.includes(q.alias));
    assert.ok(restored.includes(q.alias)&&restored.includes('#'+(1000000+i)));
  }
  assert.ok(s.messages.every(m=>m.text.length<=4096&&m.text.isWellFormed()));
});

test('regressione: rifiuto Telegram e rientro contemporaneo in un’altra query', async t => {
  const s = setup(t);
  await s.run([], [109]);
  s.response = {ok:false};
  await assert.rejects(s.run([104], []), /Telegram/);
  assert.deepEqual(s.state().snapshots[query(2).id], []);
  s.response = {ok:true};
  await s.run([104], [109]);
  assert.match(s.messages.at(-1).text, /Coda 1[\s\S]*#104[\s\S]*Coda 2[\s\S]*#109/);
  await s.run([104], [109]);
  assert.equal(s.messages.length, 2);
});

test('regressione: invio confermato seguito da errore D1 non ripete gli ID', async t => {
  const s = setup(t,1);
  await s.run([]);
  s.failAfterSend = true;
  await assert.rejects(s.run([105]), /D1/);
  s.failSave = s.failAfterSend = false;
  await s.run([105]);
  assert.equal(s.messages.length, 1);
  s.updates = [privateMessage(123, '/status', 2)];
  await s.tick(at('10:01'));
  assert.match(s.messages[1].text, /incert|non confermat/i);
});

test('nessun invio prima di aver salvato lo stato', async t => {
  const s = setup(t,1);
  await s.run([]);
  s.failSave = true;
  await assert.rejects(s.run([5]),/D1/);
  assert.equal(s.messages.length,0);
  s.failSave = false;
  await s.run([5]);
  assert.equal(s.messages.length,1);
});

test('/status mostra solo invii pendenti esclusi dal riepilogo di questo controllo',async t=>{
  const s=setup(t,1);
  await s.run([]);
  s.response={ok:false};
  await assert.rejects(s.run([19]), /Telegram/);
  s.response={ok:true};
  s.updates=[cmd('/status',2)];
  await s.tick(at('09:31'));
  assert.match(s.messages.at(-1).text,/attesa di conferma · 1/);
  s.updates=[cmd('/status',3)];
  await s.run([19,20]);
  assert.match(s.messages.at(-1).text,/#19.*#20/);
  assert.doesNotMatch(s.messages.at(-1).text,/attesa di conferma/);
});

test('un rifiuto HTTP 429 conserva anche i ticket usciti prima del nuovo tentativo', async t => {
  const s = setup(t,1);
  await s.run([]);
  s.response = Response.json({ok:false, error_code:429}, {status:429});
  await assert.rejects(s.run([19]), /Telegram/);
  s.response = {ok:true};
  await s.run([]);
  assert.match(s.messages.at(-1).text, /#19/);
  await s.run([]);
  assert.equal(s.messages.length,2);
});

test('distingue rifiuto esplicito Telegram ed errore HTTP 502 senza conferma', async t => {
  const s = setup(t,1);
  await s.run([]);
  s.response = Response.json({ok:false, error_code:500}, {status:500});
  await assert.rejects(s.run([5]),/Telegram/);
  s.response = new Response('Bad Gateway',{status:502});
  await assert.rejects(s.run([5]),/Telegram/);
  assert.equal(s.messages.length,2);
  s.response = {ok:true};
  await s.run([5]);
  assert.equal(s.messages.length,2);
  assert.ok(s.state().uncertainAt);
});

test('timeout dopo POST: nessun duplicato automatico, avviso in /status', async t => {
  const s = setup(t,1);
  await s.run([]);
  s.response = new Error('timeout');
  await assert.rejects(s.run([17]),/Telegram/);
  s.response = {ok:true};
  await s.run([17]);
  assert.equal(s.messages.length,1);
  s.updates = [privateMessage(123,'/status',2)];
  await s.tick(at('10:01'));
  assert.match(s.messages[1].text, /incert|non confermat/i);
});

test('un tick ogni minuto controlla Telegram e interroga Azure solo ai minuti 00 e 30', async t => {
  const s = setup(t,1);
  s.rows = [[1]];
  for(let i=0;i<61;i++) await s.tick(at('09:00') + i*60000);
  assert.equal(s.reads.length,3);
  assert.equal(s.messages.length,0);
  assert.equal(s.calls.filter(c=>c.url.pathname.endsWith('/getUpdates')).length,61);
});

test('solo utente e chat privata abbinati possono impartire comandi', async t => {
  const s=setup(t,1);
  await s.run([]);
  const forged=privateMessage(123,'/check',4);
  forged.message.from.id=987;
  const group=privateMessage(123,'/status',5);
  group.message.chat.type='group';
  s.updates=[privateMessage(987,'/status',2),privateMessage(987,'/check',3),forged,group];
  await s.tick(at('09:01'));
  assert.equal(s.reads.length,1);
  assert.equal(s.messages.length,0);
  s.updates=[privateMessage(123,'/status',6)];
  await s.tick(at('09:02'));
  assert.equal(s.reads.length,1);
  assert.match(s.messages[0].text,/09:00/);
  assert.doesNotMatch(s.messages[0].text,/demo|esempio|01234567|Riservato/);
  assert.equal(s.messages[0].chat_id,123);
  assert.equal(JSON.parse(s.calls.at(-2).init.body).offset,6);
});

test('/check immediato e idempotente, coalescenza con la mezz’ora e conferma se vuoto', async t => {
  const s=setup(t,1);
  await s.run([]);
  s.rows=[[88]];
  s.updates=[privateMessage(123,'/check',2), privateMessage(123,'/check',3)];
  await s.tick(at('09:05'));
  assert.equal(s.reads.length,2);
  assert.match(s.messages[0].text,/#88/);
  s.updates=[privateMessage(123,'/check',3)];
  await s.tick(at('09:06'));
  assert.equal(s.reads.length,2);
  s.updates=[privateMessage(123,'/check',4)];
  await s.tick(at('09:30'));
  assert.equal(s.reads.length,3);
  assert.equal(s.messages.length,2);
  assert.match(s.messages[1].text,/nessun/i);
});

test('PAT rifiutato: terzo errore, un avviso per episodio, ultimo successo conservato, poi recupero', async t => {
  const s = setup(t,1);
  await s.run([1]);
  await assert.rejects(s.run(new Response('',{status:401})),/401/);
  await assert.rejects(s.tick(at('09:31')),/401/);
  assert.equal(s.messages.length,0);
  await assert.rejects(s.tick(at('09:32')),/401/);
  await s.tick(at('09:33'));
  assert.equal(s.reads.length,4);
  await assert.rejects(s.run(new Response('',{status:401})),/401/);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/PAT/);
  assert.match(s.messages[0].text,/HTTP 401/);
  assert.match(s.messages[0].text,/Coda 1/);
  assert.doesNotMatch(s.messages[0].text,/PAT_di_esempio/);
  s.updates=[privateMessage(123,'/status',2)];
  await s.tick(at('10:01'));
  assert.match(s.messages[1].text,/09:00/);
  assert.match(s.messages[1].text,/10:00/);
  assert.match(s.messages[1].text,/PAT/);
  assert.match(s.messages[1].text,/Coda 1/);
  assert.match(s.messages[1].text,/3\/3/);
  await s.run([1]);
  assert.match(s.messages[2].text,/ripristin/i);
  assert.match(s.messages[2].text,/Coda 1/);
  await s.run([1]);
  assert.equal(s.messages.length,3);
  await assert.rejects(s.run(new Response('',{status:401})),/401/);
  assert.equal(s.messages.length,3);
  await assert.rejects(s.tick(at('11:31')),/401/);
  await assert.rejects(s.tick(at('11:32')),/401/);
  assert.equal(s.messages.length,4);
});

test('il ripristino è per query anche se un’altra rimane in errore', async t => {
  const s = setup(t);
  await s.run([], []);
  const denied = () => new Response('', {status:401});
  await assert.rejects(s.run(denied(), denied()), /401/);
  await assert.rejects(s.tick(at('09:31')), /401/);
  await assert.rejects(s.tick(at('09:32')), /401/);
  assert.match(s.messages[0].text,/Coda 1[\s\S]*Coda 2/);
  await assert.rejects(s.run([], new Response('', {status:404})), /404/);
  assert.match(s.messages.at(-1).text,/ripristin/i);
  assert.match(s.messages.at(-1).text,/Coda 1/);
  assert.doesNotMatch(s.messages.at(-1).text,/Coda 2/);
  assert.equal(s.state().lastSuccess, at('09:00'));
  assert.equal(s.state().errors,1);
  assert.equal(s.messages.length, 2);
  await s.run([], []);
  assert.match(s.messages[2].text,/Coda 2/);
  assert.doesNotMatch(s.messages[2].text,/Coda 1/);
});

test('scadenza facoltativa in UTC: una volta per data, senza divulgare il PAT', async t => {
  const s=setup(t,1);
  s.env.PAT_EXPIRES_ON='2026-03-02';
  await s.run([]);
  assert.equal(s.messages.length,0);
  await s.tick(at('09:00') + 86400000);
  await s.tick(at('09:30') + 86400000);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/2026-03-02/);
  assert.match(s.messages[0].text,/PAT/);
  s.env.PAT_EXPIRES_ON='2026-02-31';
  await assert.rejects(s.tick(at('10:00') + 86400000),/PAT_EXPIRES_ON/);
});

test('se getUpdates fallisce, una query già abbinata viene comunque controllata', async t => {
  const s=setup(t,1);
  await s.run([8]);
  s.pollError = true;
  await assert.rejects(s.run([]),/Telegram/);
  assert.equal(s.reads.length,2);
  assert.deepEqual(s.state().snapshots[query(1).id],[]);
});

test('due esecuzioni concorrenti non inviano due volte', async t => {
  const s = setup(t,1);
  await s.run([]);
  s.rows=[[14]];
  await Promise.all([s.tick(at('09:30')),s.tick(at('09:30'))]);
  assert.equal(s.messages.length,1);
});

test('migrazione una tantum dalla vecchia KV senza perdere la prima differenza', async t => {
  const s=setup(t,1);
  delete s.env.PAIR_CODE;
  s.env.STATE={get:async k=>k==='telegram-chat'?'123':{[query(1).id]:[4]}};
  await s.run([4,5]);
  delete s.env.STATE;
  await s.run([4,5]);
  assert.equal(s.state().chat,123);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/#5/);
  assert.doesNotMatch(s.messages[0].text,/#4/);
});

test('titoli facoltativi: batch unico per i soli nuovi ID, privacy, link e offset Unicode', async t => {
  const s=setup(t);
  s.env.SHOW_TITLES='true';
  s.env.SHOW_LINKS='true';
  await s.run([101],[]);
  s.titles=Response.json({value:[{id:7,fields:{'System.Title':'Bug 😀\nurgente https://invalid.example'}},{id:9,fields:{'System.Title':'Altra prova'}}]});
  await s.run([101,7],[7,9]);
  assert.equal(s.batches.length,1);
  const [{url,init}]=s.batches;
  assert.equal(url.href,'https://dev.azure.com/esempio/_apis/wit/workitemsbatch?api-version=7.1');
  assert.equal(init.method,'POST');
  assert.equal(init.redirect,'manual');
  assert.deepEqual(JSON.parse(init.body),{ids:[7,9],fields:['System.Title'],errorPolicy:'Omit'});
  const m=s.messages[0];
  assert.match(m.text,/Bug 😀 urgente/);
  assert.doesNotMatch(m.text,/invalid.example|#101/);
  assert.equal(m.entities.length,3);
  for (const e of m.entities) {
    const id=m.text.slice(e.offset,e.offset+e.length).slice(1);
    assert.equal(e.type,'text_link');
    assert.equal(e.url,'https://dev.azure.com/esempio/Progetto%20QA/_workitems/edit/'+id);
  }
  assert.doesNotMatch(JSON.stringify(s.state()),/Bug|prova|QA|PAT_di_esempio|token_di_esempio/);
});

test('titoli e link indipendenti, fallback sugli ID quando la chiamata batch fallisce', async t => {
  const s=setup(t,1);
  await s.run([]);
  s.env.SHOW_LINKS='true';
  await s.run([8]);
  assert.equal(s.batches.length,0);
  assert.equal(s.messages[0].entities[0].type,'text_link');
  delete s.env.SHOW_LINKS;
  s.env.SHOW_TITLES='true';
  s.titles=new Response('private',{status:500});
  await s.run([8,9]);
  assert.match(s.messages[1].text,/#9/);
  assert.equal(s.messages[1].entities,undefined);
  assert.doesNotMatch(s.messages[1].text,/private/);
});

test('40 query con titoli e link entro i limiti Telegram e del batch Azure', async t => {
  const s=setup(t,40);
  s.env.SHOW_LINKS=s.env.SHOW_TITLES='true';
  await s.run(...s.queries.map(()=>[]));
  const rows=s.queries.map((q,i)=>Array.from({length:90},(_,j)=>1000000000+1000*i+j));
  s.titles=Response.json({value:rows.map(([id])=>({id,fields:{'System.Title':'🧩'.repeat(130)}}))});
  await s.run(...rows);
  const m=s.messages[0];
  assert.ok(m.text.length<=4096 && m.text.isWellFormed());
  assert.ok(m.entities.length<=100);
  assert.ok(JSON.parse(s.batches[0].init.body).ids.length<=200);
  assert.match(m.text,/Coda 40/);
});

const link = (n, project='Progetto%20QA') =>
  'https://dev.azure.com/esempio/' + project + '/_queries/query/' + query(n).id;
const cmd = (text, update, user=123) => privateMessage(user,text,update);

test('Telegram: partenza con sola organizzazione e primo /add subito dopo /start', async t => {
  const s = setup(t,1);
  s.env.QUERIES = JSON.stringify({organization:'Esempio'});
  s.updates.push(cmd('/add Bug urgenti ' + link(1) + '/?ignored=privato', 2));
  await s.run([41,42]);
  assert.deepEqual(s.reads,[0]);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/Bug urgenti/);
  assert.doesNotMatch(s.messages[0].text,/#41|#42|privato|https:/);
  assert.doesNotMatch(JSON.stringify(s.state()),/privato|PAT_di_esempio|token_di_esempio/);
  delete s.env.PAIR_CODE;
  await s.run([41,42,43]);
  assert.match(s.messages[1].text,/Bug urgenti[\s\S]*#43/);
  assert.doesNotMatch(s.messages[1].text,/#41|#42/);
  assert.equal(s.env.QUERIES,JSON.stringify({organization:'Esempio'}));
});

test('Telegram: senza query /list, /add e /check guidano il proprietario senza chiamare Azure', async t => {
  const s=setup(t,1);
  s.env.QUERIES='{"organization":"esempio"}';
  await s.run([]);
  for (const [i,text] of ['/list','/add','/check'].entries()) {
    s.updates=[cmd(text,i+2)];
    await s.tick(at('09:01')+i*60000);
    assert.match(s.messages[i].text,/\/add/);
  }
  assert.equal(s.reads.length,0);
  for (const organization of ['','.', 'abc/evil','https://dev.azure.com','bad name','-bad','a'.repeat(51)]) {
    s.env.QUERIES=JSON.stringify({organization});
    await assert.rejects(s.tick(at('09:09')), /QUERIES/);
  }
});

test('Telegram: /add valida su Azure, /list distingue le origini e /remove lascia intatte le fisse', async t => {
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([1],[2]);
  s.updates=[cmd('/add Coda Mobile '+link(2,'App%20mobile'),2),cmd('/list',3)];
  await s.tick(at('09:01'));
  assert.deepEqual(s.reads,[0,1]);
  assert.match(s.calls.find(c=>c.url.pathname.endsWith(query(2).id)).url.pathname,/App%20mobile/);
  const added=s.messages.at(-1).text;
  for (const name of ['Coda Mobile','Coda 1','Cloudflare','Telegram']) assert.ok(added.includes(name));
  assert.doesNotMatch(added,/App%20mobile|App mobile|dev.azure|#2/);
  s.updates=[cmd('/remove Coda 1',4)];
  await s.tick(at('09:02'));
  assert.match(s.messages.at(-1).text,/Cloudflare/);
  s.updates=[cmd('/remove coda Mobile',5)];
  await s.tick(at('09:03'));
  assert.match(s.messages.at(-1).text,/Coda Mobile/);
  assert.doesNotMatch(JSON.stringify(s.state()),new RegExp(query(2).id));
  s.updates=[cmd('/list',6)];
  await s.run([1,3],[2,4]);
  assert.deepEqual(s.reads,[0,1,0]);
  assert.match(s.messages.at(-1).text,/#3/);
  assert.doesNotMatch(s.messages.at(-1).text,/Mobile|#4/);
});

test('Telegram: i comandi da estranei, gruppi e prima del pairing non leggono né modificano query', async t => {
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  const text='/add Altra '+link(2);
  s.updates=[cmd(text,1),cmd('/start '+code,2)];
  await s.run([1],[2]);
  const group=cmd(text,5);
  group.message.chat.type='group';
  s.updates=[cmd(text,3,789),cmd('/list',4,789), group,cmd('/remove Altra',6,789)];
  await s.tick(at('09:04'));
  assert.deepEqual(s.reads,[0]);
  assert.equal(s.messages.length,0);
  assert.doesNotMatch(JSON.stringify(s.state()),/Altra/);
});

test('Telegram: URL manipolati, alias non valido e altre organizzazioni non ricevono il PAT', async t => {
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([],[]);
  const urls = [link(2).replace('https','http'),link(2).replace('esempio','altra'),
    link(2).replace('.com','.com.evil.test'),link(2).replace('dev.azure.com','demo@dev.azure.com'),
    link(2,'..'),link(2,'%2e%2e'),link(2,'a%2fb'),link(2,'test%5cevil'),link(2,'a%00b'),
    link(2,'a%'), link(2)+'/edit', link(2).slice(0,-2), 'https://evil.test/?url='+link(2)];
  const invalid = urls.map(url=>'/add Inbox '+url).concat(['/add <i>X</i> '+link(2),'/add '+ 'x'.repeat(33)+' '+link(2)]);
  for(const [i,text] of invalid.entries()){
    s.updates=[cmd(text,i+2)];
    await s.tick(at('09:01')+i*60000);
    assert.equal(s.messages.length,i+1);
    assert.doesNotMatch(s.messages.at(-1).text,/evil\.test|PAT_di_esempio|demo@/);
  }
  assert.equal(s.calls.filter(c=>c.url.hostname!=='api.telegram.org').length,1);
  assert.doesNotMatch(JSON.stringify(s.state()),/Inbox/);
});

test('Telegram: duplicati per alias o GUID respinti prima di accedere ad Azure', async t => {
  const s=setup(t,3);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([],[],[]);
  s.updates=[cmd('/add Altro '+link(1),2),cmd('/add CODA 1 '+link(2),3),
    cmd('/add Seconda '+link(2),4), cmd('/add seconda '+link(3),5)];
  await s.tick(at('09:01'));
  assert.deepEqual(s.reads,[0,1]);
  assert.match(s.messages.at(-1).text,/già/i);
  s.updates=[cmd('/add Seconda '+link(2),4)];
  await s.tick(at('09:02'));
  assert.equal(s.messages.length,1);
  assert.deepEqual(s.reads,[0,1]);
});

test('Telegram: query inaccessibile, non flat o non trovata non viene salvata', async t => {
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([1],[]);
  const bad=[new Response('org segreta',{status:403}),{queryType:'tree'},new Response('',{status:404})];
  for (const [i,row] of bad.entries()){
    s.rows[1]=row;
    s.updates=[cmd('/add Seconda '+link(2),2+i)];
    await s.tick(at('09:01')+60000*i);
    assert.match(s.messages.at(-1).text,/non aggiunta/i);
    assert.doesNotMatch(s.messages.at(-1).text,/org segreta|PAT_di_esempio/);
    assert.doesNotMatch(JSON.stringify(s.state()),new RegExp(query(2).id));
  }
  s.rows[1]=[];
  s.updates=[cmd('/add Seconda '+link(2),6)];
  await s.tick(at('09:05'));
  assert.deepEqual(s.state().snapshots[query(2).id],[]);
  await s.run([1],[4]);
  assert.match(s.messages.at(-1).text,/#4/);
});

test('Telegram: nessun doppio accesso ad Azure quando /add coincide con controllo e /check', async t => {
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([],[]);
  s.updates=[cmd('/add Seconda '+link(2),2),cmd('/check',3)];
  await s.run([90],[92]);
  assert.deepEqual(s.reads.slice(1).sort(),[0,1]);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/#90/);
  assert.match(s.messages[0].text,/Seconda/);
  assert.doesNotMatch(s.messages[0].text,/#92/);
});

test('Telegram: limite combinato di 40 e nessun superamento del limite del messaggio', async t => {
  const s=setup(t,40);
  await s.run(...s.queries.map(()=>[]));
  s.updates=[cmd('/add Extra '+link(41),2),cmd('/list',3)];
  await s.run(...s.queries.map((_,i)=>[i+10]));
  assert.equal(s.reads.length,80);
  const all=s.messages.map(m=>m.text).join('\n');
  assert.match(all,/limite.*40/i);
  assert.match(all,/#49/);
  assert.match(all,/Coda 40/);
  assert.ok(s.messages.every(m=>m.text.length<=4096));
});

test('Telegram: la conferma arriva dopo il salvataggio, ripetere lo stesso comando non duplica',async t=>{
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([1],[2]);
  s.updates=[cmd('/add Mobile '+link(2),2)];
  s.failSave=true;
  await assert.rejects(s.tick(at('09:01')),/D1/);
  assert.equal(s.messages.length,0);
  s.failSave=false;
  s.updates=[cmd('/add Mobile '+link(2),2)];
  await s.tick(at('09:02'));
  assert.equal(s.messages.length,1);
  s.updates=[cmd('/add Mobile '+link(2),2)];
  await s.tick(at('09:03'));
  assert.equal(s.messages.length,1);
});

test('Telegram: conserva gli update oltre il limite di modifiche del singolo ciclo', async t=>{
  const s=setup(t,6);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([1],[],[],[],[],[]);
  s.updates=[2,3,4,5,6].map(n=>cmd('/add Altra '+n+' '+link(n),n));
  await s.tick(at('09:03'));
  assert.equal(s.state().offset,6);
  assert.equal(s.reads.length,5);
  s.updates=[cmd('/add Altra 6 '+link(6),6)];
  await s.tick(at('09:04'));
  assert.equal(s.reads.length,6);
  assert.equal(s.state().offset,7);
});

test('Telegram: se una query diventa fissa ha precedenza e non perde lo storico', async t => {
  const s=setup(t,2);
  s.env.QUERIES=JSON.stringify([query(1)]);
  await s.run([], [7]);
  s.updates=[cmd('/add Mobile '+link(2),2)];
  await s.tick(at('09:01'));
  s.env.QUERIES=JSON.stringify(s.queries);
  s.updates=[cmd('/list',3)];
  await s.run([], [7,8]);
  assert.deepEqual(s.reads,[0,1,0,1]);
  assert.match(s.messages.at(-1).text,/Coda 2/);
  assert.match(s.messages.at(-1).text,/#8/);
  assert.doesNotMatch(s.messages.at(-1).text,/#7|Mobile/);
});

test('Telegram: una query oscurata da una fissa non si può duplicare e rimuovere solo in parte', async t=>{
  const s=setup(t,2);
  s.env.QUERIES='{"organization":"esempio"}';
  s.updates.push(cmd('/add Inbox '+link(1),2));
  await s.run([1],[10]);
  s.env.QUERIES=JSON.stringify([{...query(2),alias:'Inbox'}]);
  s.updates=[cmd('/add Altra '+link(1),3)];
  await s.run([1],[10]);
  assert.match(s.messages.at(-1).text,/già/i);
  assert.deepEqual(s.reads,[0,1]);
  s.env.QUERIES='{"organization":"esempio"}';
  s.updates=[cmd('/remove Inbox',4)];
  await s.run([1,2],[10]);
  await s.run([1,2,3],[]);
  assert.deepEqual(s.reads,[0,1]);
  assert.doesNotMatch(JSON.stringify(s.state()),new RegExp(query(1).id));
});

test('Telegram: il passaggio a zero query elimina lo storico e gli invii pendenti',async t=>{
  const s=setup(t,1);
  await s.run([11]);
  s.response={ok:false};
  await assert.rejects(s.run([11,12]),/Telegram/);
  s.response={ok:true};
  s.env.QUERIES='{"organization":"esempio"}';
  await s.tick(at('09:31'));
  assert.deepEqual(s.state().pending,{});
  assert.deepEqual(s.state().snapshots,{});
  s.env.QUERIES=JSON.stringify(s.queries);
  await s.run([11,12,13]);
  assert.equal(s.messages.length,1);
});

test('Telegram: il promemoria PAT resta attivo da solo anche senza query',async t=>{
  const s=setup(t,1);
  s.env.QUERIES='{"organization":"esempio"}';
  s.env.PAT_EXPIRES_ON='2026-03-01';
  await s.run([]);
  await s.run([]);
  assert.deepEqual(s.reads,[]);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/PAT/);
  assert.equal(s.state().lastSuccess,undefined);
});

test('Telegram: /list non accorcia le notifiche e resta nei limiti con 40 query corpose', async t=>{
  const s=setup(t,40);
  await s.run(...s.queries.map(()=>[]));
  s.updates=[cmd('/list',2)];
  await s.run(...s.queries.map((q,i)=>Array.from({length:50},(_,j)=>1000000000+1000*i+j)));
  assert.equal(s.messages.length,2);
  assert.ok(s.messages.every(m=>m.text.length<=4096));
  assert.match(s.messages[0].text,/#1000039000/);
  assert.match(s.messages[1].text,/Cloudflare[\s\S]*Coda 40/);
});

// Attiva la descrizione per la prima query e porta i ticket indicati in consegna.
const picture = n => 'fedcba98-1234-4321-8888-' + String(n).padStart(12, '0');
const img = n => '<img src="https://dev.azure.com/esempio/Progetto%20QA/_apis/wit/attachments/' + picture(n) +
  '?fileName=schermata' + n + '.png" alt="x">';
async function described(t, tickets, count = 1) {
  const s = setup(t, count);
  t.mock.method(globalThis, 'setTimeout', run => queueMicrotask(run));
  s.tickets = tickets;
  s.updates.push(cmd('/desc on Coda 1', 2));
  await s.run(...s.queries.map(() => []));
  s.messages.length = 0;
  return s;
}
const ticket = (description, more) => ({'System.Title': 'Nuovo campo', 'System.Description': description, ...more});
const news = s => s.run(Object.keys(s.tickets).map(Number));

test('Descrizione: /add propone la scelta con due pulsanti, che sono comandi veri', async t => {
  const s=setup(t,1);
  s.env.QUERIES='{"organization":"esempio"}';
  s.updates.push(cmd('/add Assegnati a me '+link(1),2));
  await s.run([5]);
  const {text,reply_markup}=s.messages[0];
  assert.match(text,/descrizione/);
  const [[on,off]]=reply_markup.keyboard;
  assert.deepEqual([on.text,off.text],['/desc on Assegnati a me','/desc off Assegnati a me']);
  assert.deepEqual(s.state().descriptions,{});
  s.updates=[cmd(on.text,3),cmd('/list',4)];
  await s.tick(at('09:01'));
  assert.deepEqual(s.state().descriptions,{[query(1).id]:true});
  assert.deepEqual(s.messages[1].reply_markup,{remove_keyboard:true});
  assert.match(s.messages[1].text,/• Assegnati a me · con descrizione/);
  s.updates=[cmd(off.text,5)];
  await s.tick(at('09:02'));
  assert.deepEqual(s.state().descriptions,{});
});

test('Descrizione: vale anche per le query fisse, alias ignoto spiegato, estranei ignorati', async t => {
  const s=setup(t,1);
  s.updates.push(cmd('/desc on coda 1',2),privateMessage(456,'/desc off Coda 1',3),cmd('/desc on Altra',4),cmd('/desc',5));
  await s.run([]);
  assert.deepEqual(s.state().descriptions,{[query(1).id]:true});
  assert.equal(s.messages[0].text.match(/Usa \/desc on/g).length,2);
});

test('Descrizione: solo per le query scelte, dopo l’avviso, senza conservarla in D1', async t => {
  const s=await described(t,{7:ticket('<div>Testo riservato</div>'),8:ticket('Mai letto')},2);
  await s.run([7],[8]);
  assert.equal(s.messages.length,2);
  assert.match(s.messages[0].text,/#7[\s\S]*#8/);
  assert.equal(s.messages[1].text,'📄 #7 — Nuovo campo\n\nTesto riservato');
  assert.equal(s.messages[0].protect_content,true);
  assert.ok(!('protect_content' in s.messages[1]));
  assert.deepEqual(s.messages[1].entities,[{type:'pre',offset:0,length:s.messages[1].text.length}]);
  assert.equal(s.calls.filter(c=>/workitems\/8/.test(c.url)).length,0);
  assert.deepEqual(s.state().outbox,[]);
  assert.doesNotMatch(JSON.stringify(s.state()),/riservato|Nuovo campo/);
  await s.run([7],[8]);
  assert.equal(s.messages.length,2);
});

test('Descrizione: lo stesso ticket in due query arriva una volta sola', async t => {
  const s=await described(t,{7:ticket('Uno')},2);
  s.updates=[cmd('/desc on Coda 2',3)];
  await s.run([7],[7]);
  assert.equal(s.messages.filter(m=>m.text.startsWith('📄')).length,1);
});

test('Descrizione: HTML leggibile con righe, elenchi, tabelle, link, codice ed entità', async t => {
  const s=await described(t,{7:ticket('<style>p{color:red}</style><div>Perch&eacute; &lt;T&gt; &amp;amp; 5 &#8364;</div><div><br></div>\n<ul><li>uno</li><li><b>due</b></li></ul>' +
    '<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>' +
    '<a href="https://example.com/?a=1&amp;b=2">guida</a> <a href="https://example.com">https://example.com</a><pre>if (x)\n  y();</pre>')});
  await news(s);
  assert.equal(s.messages[1].text,'📄 #7 — Nuovo campo\n\nPerché <T> &amp; 5 €\n\n• uno\n• due\nA | B\n1 | 2\n' +
    'guida (https://example.com/?a=1&b=2) https://example.com\nif (x)\n  y();');
});

test('Descrizione: un testo lunghissimo arriva tutto, in più messaggi entro il limite', async t => {
  const words=Array.from({length:4000},(_,i)=>'parola'+i+(i%50?'':' 😀'));
  const s=await described(t,{7:ticket('<div>'+words.join(' ')+'</div><div>'+'😀'.repeat(5000)+'</div>')});
  await news(s);
  const texts=s.messages.slice(1).map(m=>m.text);
  assert.ok(texts.length>8);
  assert.ok(texts.every(x=>x.length<=4096 && x.isWellFormed()));
  assert.ok(s.messages.slice(1).every(m=>m.entities[0].length===m.text.length));
  const all=texts.join(' ');
  for (const w of words) assert.ok(all.includes(w),w);
  assert.equal(all.match(/😀/g).length,5080);
});

test('Descrizione: immagini nell’ordine del testo, scaricate con il PAT e caricate su Telegram', async t => {
  const s=await described(t,{7:ticket('<div>Prima</div>'+img(1)+'<div>Mezzo</div><a href="https://dev.azure.com/x">'+img(2)+'</a><div>Fine</div>')});
  s.images={[picture(1)]:'AAA',[picture(2)]:'BBBB'};
  await news(s);
  assert.deepEqual(s.messages.slice(1).map(m=>m.text),
    ['📄 #7 — Nuovo campo\n\nPrima','#7 · 1/2','Mezzo','#7 · 2/2','Fine']);
  assert.deepEqual(s.uploads.map(u=>[u.method,u.form.photo.name,u.form.photo.size,u.form.chat_id,u.form.protect_content]),
    [['sendPhoto','schermata1.png',3,'123',undefined],['sendPhoto','schermata2.png',4,'123',undefined]]);
  const reads=s.calls.filter(c=>c.url.pathname.includes('/attachments/'));
  assert.ok(reads.every(c=>c.init.headers.Authorization && c.init.redirect==='manual'));
  assert.ok(s.calls.filter(c=>c.url.hostname==='api.telegram.org').every(c=>!c.init.headers?.Authorization));
});

test('Descrizione: immagini Markdown e indirizzo visualstudio.com', async t => {
  const url='https://esempio.visualstudio.com/_apis/wit/attachments/'+picture(3)+'?fileName=a%2F..b.png';
  const s=await described(t,{7:ticket('## Titolo\nList<str> a < b\n![x]('+url+' =300x200)\nfine')});
  s.images={[picture(3)]:'AAA'};
  await news(s);
  assert.equal(s.messages[1].text,'📄 #7 — Nuovo campo\n\n## Titolo\nList<str> a < b');
  assert.equal(s.uploads[0].form.photo.name,'a_..b.png');
  assert.equal(s.messages[3].text,'fine');
});

test('Descrizione: il PAT non raggiunge mai immagini di altri host o organizzazioni', async t => {
  const id=picture(1);
  const bad=['https://evil.example/_apis/wit/attachments/'+id,'https://dev.azure.com.evil.example/esempio/_apis/wit/attachments/'+id,
    'https://dev.azure.com/altra/_apis/wit/attachments/'+id,'https://dev.azure.com@evil.example/esempio/_apis/wit/attachments/'+id,
    'http://dev.azure.com/esempio/_apis/wit/attachments/'+id,'data:image/png;base64,AAAA','file:///c:/x.png'];
  const s=await described(t,{7:ticket(bad.map(u=>'<img src="'+u+'">').join('<br>'))});
  await news(s);
  assert.equal(s.uploads.length,0);
  assert.ok(s.calls.every(c=>['api.telegram.org','dev.azure.com'].includes(c.url.hostname)));
  assert.equal(s.calls.filter(c=>c.url.pathname.includes('/attachments/')).length,0);
  assert.equal(s.messages[1].text.match(/Immagine esterna/g).length,5);
  assert.equal(s.messages[1].text.match(/Immagine non supportata/g).length,2);
});

test('Descrizione: bug con passaggi, campo vuoto e sola immagine', async t => {
  const s=await described(t,{7:ticket(undefined,{'Microsoft.VSTS.TCM.ReproSteps':'<p>Apri il form</p>'}),8:ticket('<div><br></div>'),9:ticket(img(1))});
  s.images={[picture(1)]:'AAA'};
  await news(s);
  assert.deepEqual(s.messages.slice(1).map(m=>m.text),['📄 #7 — Nuovo campo\n\nApri il form',
    '📄 #8 — Nuovo campo\n\nNessuna descrizione.','📄 #9 — Nuovo campo','#9 · 1/1']);
});

test('Descrizione: se Telegram rifiuta la foto prova come file, poi avvisa', async t => {
  const s=await described(t,{7:ticket(img(1))});
  s.images={[picture(1)]:'AAA'};
  s.refuse={sendPhoto:400};
  await news(s);
  assert.deepEqual(s.uploads.map(u=>u.method),['sendPhoto','sendDocument']);
  assert.equal(s.messages.length,4);
  s.refuse={sendPhoto:400,sendDocument:413};
  s.tickets={8:ticket(img(1))};
  await news(s);
  assert.match(s.messages.at(-1).text,/#8 · 1\/1 · Immagine rifiutata/);
});

test('Descrizione: immagine irraggiungibile riprovata tre volte senza ripetere il testo', async t => {
  const s=await described(t,{7:ticket('Inizio'+img(1)+'Fine')});
  s.images={[picture(1)]:new Response('',{status:503})};
  await news(s);
  assert.equal(s.messages.length,2);
  const start=s.next-1800000;
  await s.tick(start+60000);
  assert.equal(s.messages.length,2);
  await s.tick(start+120000);
  assert.deepEqual(s.messages.slice(2).map(m=>m.text),['#7 · 1/1 · Immagine non disponibile · HTTP 503. Aprila su Azure DevOps.','Fine']);
  assert.deepEqual(s.state().outbox,[]);
});

test('Descrizione: ticket illeggibile segnalato dopo tre tentativi, gli altri proseguono', async t => {
  const s=await described(t,{7:new Response('',{status:403}),8:ticket('Ok')});
  await news(s);
  assert.match(s.messages[1].text,/#8/);
  const start=s.next-1800000;
  await s.tick(start+60000);
  await s.tick(start+120000);
  assert.equal(s.messages.length,3);
  assert.match(s.messages[2].text,/#7 — Descrizione non disponibile\. Accesso negato.*403/);
});

test('Descrizione: esito incerto non ripetuto, rifiuto esplicito ripreso dallo stesso punto', async t => {
  const s=await described(t,{7:ticket('Uno'+img(1)+'Due')});
  s.images={[picture(1)]:'AAA'};
  s.refuse={sendPhoto:429};
  await assert.rejects(news(s),/429/);
  assert.equal(s.state().outbox[0].part,1);
  s.refuse={sendPhoto:502};
  const start=s.next-1800000;
  await assert.rejects(s.tick(start+60000),/502/);
  assert.ok(s.state().uncertainAt);
  delete s.refuse;
  await s.tick(start+120000);
  assert.deepEqual(s.messages.slice(1).map(m=>m.text),['📄 #7 — Nuovo campo\n\nUno','#7 · 1/1','#7 · 1/1','Due']);
});

test('Descrizione: tanti ticket e immagini restano entro 50 richieste per ciclo e arrivano tutti', async t => {
  const ids=Array.from({length:12},(_,i)=>i+1);
  const s=await described(t,Object.fromEntries(ids.map(i=>[i,ticket('T'+i+img(1)+img(2)+img(3))])),30);
  s.images={[picture(1)]:'A',[picture(2)]:'B',[picture(3)]:'C'};
  const {prepare}=s.env.DB;
  let sql=0;
  s.env.DB.prepare=text=>{sql++;return prepare(text);};
  const none=s.queries.slice(1).map(()=>[]);
  let time=s.next, ticks=0;
  do {
    const before=s.calls.length; sql=0;
    s.rows=[ids,...none];
    await s.tick(time);
    assert.ok(s.calls.length-before+sql<=50,'richieste '+(s.calls.length-before+sql));
    time+=60000;
  } while (s.state().outbox.length && ++ticks<29);
  assert.equal(s.uploads.length,36);
  assert.equal(s.messages.filter(m=>m.text.startsWith('📄')).length,12);
});

test('Descrizione: /desc off e /remove svuotano la coda, /status la mostra', async t => {
  const s=await described(t,{7:new Response('',{status:503})});
  await news(s);
  const start=s.next-1800000;
  s.updates=[cmd('/status',8)];
  await s.tick(start+60000);
  assert.match(s.messages.at(-1).text,/Descrizioni in consegna · 1/);
  s.updates=[cmd('/desc off Coda 1',9)];
  await s.tick(start+120000);
  assert.deepEqual(s.state().outbox,[]);
  assert.match(s.messages.at(-1).text,/disattivata/);
});

test('Descrizione: un Markdown malformato non blocca il Worker', async t => {
  const s=await described(t,{7:ticket('![x]('.repeat(10000)+' '.repeat(20000)+'fine')});
  const start=performance.now();
  await news(s);
  assert.ok(performance.now()-start<2000);
  assert.match(s.messages.at(-1).text,/fine$/);
});

test('Descrizione: un testo rifiutato come non valido non blocca i ticket successivi', async t => {
  const s=await described(t,{7:ticket('Uno'),8:ticket('Due')});
  const send=s.response;
  s.rows=[[7,8]];
  const time=s.next;
  s.pick=body=>body.text.startsWith('📄 #7')?Response.json({ok:false},{status:400}):Response.json(send);
  await assert.rejects(s.tick(time),/400/);
  assert.ok(s.state().uncertainAt);
  await s.tick(time+60000);
  assert.equal(s.messages.filter(m=>m.text.startsWith('📄 #7')).length,1);
  assert.match(s.messages.at(-1).text,/#8[\s\S]*Due/);
  assert.deepEqual(s.state().outbox,[]);
});

test('BOT_LANGUAGE: inglese se manca o non è riconosciuta, italiano con it', async t => {
  for (const [value, title] of [
    [undefined, 'Azure Boards status'], ['', 'Azure Boards status'], ['fr', 'Azure Boards status'],
    ['en', 'Azure Boards status'], ['it', 'Stato Azure Boards'], [' IT ', 'Stato Azure Boards'], ['it-IT', 'Stato Azure Boards']
  ]) await t.test(String(value), async t => {
    const s = setup(t);
    if (value === undefined) delete s.env.BOT_LANGUAGE;
    else s.env.BOT_LANGUAGE = value;
    s.updates.push(cmd('/status', 2));
    await s.run([1], []);
    assert.match(s.messages.at(-1).text, new RegExp(title));
  });
});

test('in inglese comandi, avvisi, descrizioni ed errori non contengono testo italiano', async t => {
  const s = setup(t);
  delete s.env.BOT_LANGUAGE;
  await s.run([1], []);
  s.updates = [cmd('/desc', 2), cmd('/desc on Coda 1', 3), cmd('/remove', 4), cmd('/remove Coda 2', 5), cmd('/list', 6), cmd('/add', 7)];
  s.tickets = {2: {'System.Title': 'Sample', 'System.Description': '<p>Hello</p>'}};
  await s.run([1, 2], []);
  s.updates = [cmd('/check', 8), cmd('/status', 9)];
  await assert.rejects(s.run([1, 2], new Response('', {status: 404})), /HTTP 404/);
  const time = s.next;
  for (let i = 1; i < 4; i++) await s.tick(time - 1800000 + i * 60000).catch(() => {});
  const all = s.messages.map(m => m.text ?? '').join('\n');
  for (const expected of ['Use /desc on or /desc off', 'Descriptions are on for “Coda 1”', 'Use /remove followed', 'This is a fixed query',
    ' · with description', 'Use /add Query name URL', '🎫 New items', 'Hello', 'Check completed', 'Last check · ',
    'Query not found or not accessible', '⚠️ Read failed after 3 attempts']) {
    assert.ok(all.includes(expected), expected + '\n---\n' + all);
  }
  assert.doesNotMatch(all, /[àèéìòù«»]|\b(?:Usa|Nessun\w*|Ultimo|Descrizion\w*|Nuovi|Lettura|Controllo|Ticket già)\b/);
});

test('le due lingue hanno gli stessi messaggi e nessuno è inutilizzato', () => {
  const source = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8');
  const texts = Function(/const texts = \{[\s\S]*?\n\};/.exec(source)[0] + '\nreturn texts;')();
  const shape = table => Object.entries(table).map(([key, value]) => key + ':' + (value.length && typeof value === 'function' ? value.length : typeof value));
  assert.deepEqual(shape(texts.en), shape(texts.it));
  const used = new Set([...source.matchAll(/\bwords\.(\w+)/g)].map(m => m[1]));
  assert.deepEqual([...used].sort(), Object.keys(texts.en).sort());
});
