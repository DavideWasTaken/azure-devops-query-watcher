import { test } from 'node:test';
import assert from 'node:assert/strict';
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
    QUERIES: JSON.stringify(queries), PAIR_CODE: code,
    DB: {prepare}
  };
  const rig = {
    env, db, queries, reads, messages, batches, updates: [privateMessage(123)],
    next: Date.parse('2026-03-01T09:00:00Z'),
    state() {return JSON.parse(db.prepare('SELECT data FROM watcher').get().data);},
    response: { ok: true, result: { message_id: 1 } }, calls: [],
    async run(...rows) {
      rig.rows = rows;
      const time = rig.next;
      rig.next += 1800000;
      return rig.tick(time);
    },
    async tick(time) {
      return worker.scheduled({ cron: '* * * * *', scheduledTime: time }, env, {});
    }
  };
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
      if (!url.pathname.endsWith('/sendMessage')) throw new Error('Metodo inatteso');
      messages.push(JSON.parse(init.body));
      if (rig.failAfterSend) rig.failSave = true;
      if (rig.response instanceof Error) throw rig.response;
      if (rig.response instanceof Response) return rig.response;
      return Response.json(rig.response);
    }
    if (url.pathname.endsWith('/workitemsbatch')) {
      batches.push({url,init});
      return rig.titles ?? Response.json({value:[]});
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
  assert.equal(s.calls.length, 5);
  assert.equal(s.messages.length, 1);
  assert.match(s.messages[0].text, /PAT/);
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

test('PAT rifiutato: un avviso per episodio, ultimo successo conservato, poi recupero', async t => {
  const s = setup(t,1);
  await s.run([1]);
  await assert.rejects(s.run(new Response('',{status:401})),/401/);
  await assert.rejects(s.run(new Response('',{status:403})),/403/);
  assert.equal(s.messages.length,1);
  assert.match(s.messages[0].text,/PAT/);
  assert.doesNotMatch(s.messages[0].text,/PAT_di_esempio/);
  s.updates=[privateMessage(123,'/status',2)];
  await s.tick(at('10:01'));
  assert.match(s.messages[1].text,/09:00/);
  assert.match(s.messages[1].text,/10:00/);
  assert.match(s.messages[1].text,/PAT/);
  await s.run([1]);
  assert.equal(s.messages.length,2);
  await assert.rejects(s.run(new Response('',{status:401})),/401/);
  assert.equal(s.messages.length,3);
});

test('il PAT torna valido anche se una query è stata eliminata', async t => {
  const s = setup(t);
  await s.run([], []);
  const denied = () => new Response('', {status:401});
  await assert.rejects(s.run(denied(), denied()), /401/);
  await assert.rejects(s.run([], new Response('', {status:404})), /404/);
  assert.equal(s.state().denied, false);
  assert.equal(s.state().lastSuccess, at('09:00'));
  await assert.rejects(s.run(denied(), denied()), /401/);
  assert.equal(s.messages.length, 2);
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
