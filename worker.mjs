// Cloudflare Worker per Azure Boards. Solo trigger pianificato, nessun accesso HTTP.
// D1: DB. Secrets: QUERIES, AZURE_PAT, TELEGRAM_TOKEN, PAIR_CODE (prima attivazione).

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validAlias = s => typeof s === 'string' && /^[\p{L}\p{N} _-]{1,32}$/u.test(s) && s.trim().length > 0;
const folded = s => s.trim().toLowerCase();
const validId = n => Number.isSafeInteger(n) && n > 0;
const segment = s => typeof s === 'string' && s.length > 0 && s.length <= 256 &&
  s.trim() === s && s !== '.' && s !== '..' && !/[\\/\x00-\x1f\x7f]/.test(s);

function configuration(env) {
  if (!env.DB || !env.AZURE_PAT?.trim() || !/^\d+:[a-zA-Z0-9_-]+$/.test(env.TELEGRAM_TOKEN ?? '')) {
    throw new Error('Verifica DB, AZURE_PAT e TELEGRAM_TOKEN.');
  }
  const date = env.PAT_EXPIRES_ON;
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)) {
    throw new Error('PAT_EXPIRES_ON richiede una data valida nel formato AAAA-MM-GG.');
  }
  let queries;
  try { queries = JSON.parse(env.QUERIES); } catch { /* Errore generico senza dati privati. */ }
  if (typeof queries?.organization === 'string' && Object.keys(queries).length === 1 &&
      /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/i.test(queries.organization)) {
    return {organization: queries.organization, fixed: []};
  }
  if (!Array.isArray(queries) || !queries.length || queries.length > 40) {
    throw new Error('QUERIES deve contenere l’organizzazione o da 1 a 40 query in formato JSON.');
  }
  const ids = new Set(), aliases = new Set();
  for (const [i, q] of queries.entries()) {
    if (!segment(q?.organization) || !segment(q.project) ||
        q.organization.toLowerCase() !== queries[0].organization.toLowerCase() ||
        !validAlias(q.alias) || typeof q.id !== 'string' || !guid.test(q.id) ||
        ids.has(q.id.toLowerCase()) || aliases.has(folded(q.alias))) {
      throw new Error('QUERIES contiene una voce non valida o duplicata in posizione ' + (i + 1));
    }
    q.id = q.id.toLowerCase();
    q.alias = q.alias.trim();
    ids.add(q.id);
    aliases.add(q.alias.toLowerCase());
  }
  return {organization: queries[0].organization, fixed: queries};
}

// Non propagare mai errori di rete grezzi. L'URL di Telegram contiene il token.
async function request(service, url, init) {
  let response;
  try {
    // Non inoltrare le credenziali a un URL di reindirizzamento. Anche i 3xx falliscono sotto.
    response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  } catch {
    throw Object.assign(new Error(service + ' non raggiungibile o richiesta scaduta.'), {network: true});
  }
  const status = response.status;
  const unexpected = service === 'Azure DevOps' && (status === 203 || /text\/html/i.test(response.headers.get('content-type')));
  if (!response.ok || unexpected) {
    let rejected = status >= 400 && status < 500 && status !== 408;
    if (service === 'Telegram' && !rejected) {
      // Un 5xx di un proxy, da solo, non dice se il bot ha ricevuto il messaggio.
      const body = await response.json().catch(() => null);
      rejected = body?.ok === false;
    }
    const retryAfter = status === 429 || status === 503 ? response.headers.get('retry-after') : null;
    throw Object.assign(new Error(service + ' HTTP ' + status), {status, retryAfter, rejected});
  }
  try { return await response.json(); } catch {
    throw Object.assign(new Error(service + ' ha restituito una risposta non valida.'), {status});
  }
}

// Il codice HTTP ha precedenza sul formato della risposta. Anche un 503 può essere HTML.
function diagnosis({status, network}) {
  if (network) return 'Errore di rete o timeout';
  if (status === 401) return 'Autenticazione rifiutata. Verifica la validità del PAT';
  if (status === 403) return 'Accesso negato. Verifica permessi e regole aziendali';
  if (status === 404) return 'Query non trovata o non accessibile';
  if (status === 429) return 'Limite di richieste raggiunto';
  if (status === 408 || status >= 500) return 'Errore temporaneo di Azure';
  if (status >= 400) return 'Richiesta rifiutata da Azure';
  if (status >= 300) return 'Reindirizzamento inatteso';
  if (status) return 'Risposta inattesa di Azure';
  return 'Verifica che la query restituisca un elenco semplice';
}

function nextAttempt(time, retryAfter) {
  const nextMinute = (Math.floor(time / 60000) + 1) * 60000;
  if (!retryAfter) return nextMinute;
  // La risposta può arrivare ben dopo l'orario pianificato del cron.
  const until = /^\d+(?:\.\d+)?$/.test(retryAfter)
    ? Date.now() + Math.ceil(Number(retryAfter) * 1000) : Date.parse(retryAfter);
  return Number.isSafeInteger(until) ? Math.max(nextMinute, until) : nextMinute;
}

async function telegram(env, method, body) {
  const result = await request('Telegram', 'https://api.telegram.org/bot' + env.TELEGRAM_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (result?.ok !== true) {
    throw Object.assign(new Error('Telegram non ha confermato la richiesta.'), {rejected: result?.ok === false});
  }
  return result.result;
}

async function commands(env, state, time) {
  if (!state.chat && !/^[a-f0-9]{32}$/.test(env.PAIR_CODE ?? '')) {
    throw new Error('Manca un PAIR_CODE valido per il primo abbinamento.');
  }
  // Gli update scadono dopo 24 ore. Telegram può riassegnare numeri casuali dopo una lunga pausa.
  const offset = time - state.cursorTime < 86400000 ? state.offset : undefined;
  const updates = await telegram(env, 'getUpdates', {allowed_updates: ['message'], limit: 100, offset});
  if (!Array.isArray(updates)) throw new Error('Aggiornamenti Telegram non validi.');
  const messages = [];
  let cursor = offset ?? 0;
  for (const {update_id, message} of updates) {
    if (!Number.isSafeInteger(update_id) || update_id < (offset ?? 0)) continue;
    cursor = Math.max(cursor, update_id + 1);
    state.offset = cursor;
    state.cursorTime = time;
    if (message?.chat?.type !== 'private' || !validId(message.chat.id) ||
        message.from?.id !== message.chat.id || message.from.is_bot) continue;
    messages.push({id: update_id, chat: message.chat.id, text: message.text});
  }
  // Verifica l'intero batch prima di accettare comandi inviati subito dopo /start.
  let pairedAt = -1;
  const requests = [];
  if (!state.chat) {
    const matches = messages.filter(m => m.text === '/start ' + env.PAIR_CODE);
    if (new Set(matches.map(m => m.chat)).size !== 1) return requests;
    state.chat = matches[0].chat;
    pairedAt = Math.min(...matches.map(m => m.id));
  }
  let edits = 0;
  for (const m of messages) {
    if (m.chat !== state.chat || m.id <= pairedAt || typeof m.text !== 'string') continue;
    const text = m.text.trim();
    if (/^\/(?:add|remove)(?:\s|$)/.test(text)) {
      // Lascia a Telegram le modifiche in eccesso per il prossimo minuto.
      // Anche con 40 query fisse restiamo entro il budget di richieste esterne.
      if (++edits > 4) {
        state.offset = m.id;
        break;
      }
      requests.push(text);
    } else if (['/check','/status','/list'].includes(text)) {
      requests.push(text);
    }
  }
  return requests;
}

// Il link ricevuto in chat serve solo a estrarre i dati. Il PAT è inviato
// esclusivamente all'API costruita da readIds per l'organizzazione configurata.
function parseAddition(text, organization) {
  const parts = /^\/add\s+(.+?)\s+(\S+)$/i.exec(text);
  if (!parts || !validAlias(parts[1])) return;
  const path = /^https:\/\/dev\.azure\.com\/([^/?#\\]+)\/([^/?#\\]+)\/_queries\/query\/([a-f0-9-]+)\/?(?:[?#].*)?$/i.exec(parts[2]);
  if (!path || !guid.test(path[3])) return;
  try {
    const org = decodeURIComponent(path[1]), project = decodeURIComponent(path[2]);
    if (org.toLowerCase() !== organization.toLowerCase() || !segment(project)) return;
    return {organization, project, id: path[3].toLowerCase(), alias: parts[1].trim()};
  } catch { return; }
}

const conflicts = (item, q) => item.id === q.id || folded(item.alias) === folded(q.alias);

function activeQueries({organization, fixed}, state) {
  const queries = [...fixed];
  for (const q of state.added ?? []) {
    if (queries.length >= 40) break;
    if (folded(q.organization) === folded(organization) &&
        !queries.some(item => conflicts(item, q))) queries.push(q);
  }
  return queries;
}

async function manageQueries(env, config, state, requests) {
  const replies = [], seeded = new Set();
  let queries = activeQueries(config, state);
  for (const text of requests) {
    if (text.startsWith('/remove')) {
      const alias = folded(text.slice('/remove'.length));
      const q = queries.find(item => folded(item.alias) === alias);
      if (!q) {
        replies.push('Usa /remove seguito dall’alias esatto indicato da /list.');
      } else if (config.fixed.includes(q)) {
        replies.push('Query fissa. Modifica QUERIES su Cloudflare per rimuoverla.');
      } else {
        state.added = state.added.filter(item => item.id !== q.id);
        delete state.snapshots[q.id];
        delete state.pending[q.id];
        delete state.issues[q.id];
        delete state.reported[q.id];
        queries = activeQueries(config, state);
        replies.push('Monitoraggio interrotto per «' + q.alias + '».');
      }
    } else if (text.startsWith('/add')) {
      const q = parseAddition(text, config.organization);
      if (!q) {
        replies.push('Usa /add Nome query URL con il link dev.azure.com della tua organizzazione. Niente token in chat.');
      } else if (config.fixed.some(item => conflicts(item, q)) ||
        state.added?.some(item => folded(item.organization) === folded(q.organization) && conflicts(item, q))) {
        replies.push('Query o alias già presente. Controlla /list e le eventuali sovrapposizioni con le query fisse.');
      } else if (queries.length >= 40) {
        replies.push('Raggiunto il limite di 40 query. Controlla /list.');
      } else {
        let ids;
        try { ids = await readIds(env, q); } catch (error) {
          replies.push('Query non aggiunta. ' + diagnosis(error) + httpCode(error) + '.');
          continue;
        }
        state.added ??= [];
        state.added.push(q);
        queries.push(q);
        state.snapshots[q.id] = ids;
        delete state.pending[q.id];
        seeded.add(q.id);
        replies.push('✅ Aggiunta «' + q.alias + '». Ticket già presenti · ' + ids.length + '.');
      }
    }
  }
  if (requests.includes('/list')) {
    if (!queries.length) replies.push('Nessuna query. Usa /add Nome query URL.');
    for (const [label, items] of [['Cloudflare', config.fixed], ['Telegram', queries.slice(config.fixed.length)]]) {
      if (items.length) replies.push(label + ' (' + items.length + ')\n' + items.map(q => '• ' + q.alias).join('\n'));
    }
  }
  // Elimina anche gli invii pendenti appena la query smette di essere monitorata.
  const active = new Set(queries.map(q => q.id));
  for (const map of [state.snapshots, state.pending, state.issues, state.reported]) {
    for (const id of Object.keys(map)) if (!active.has(id)) delete map[id];
  }
  return {queries, seeded, reply: replies.join('\n')};
}

async function readIds(env, q) {
  const url = 'https://dev.azure.com/' + encodeURIComponent(q.organization) + '/' +
    encodeURIComponent(q.project) + '/_apis/wit/wiql/' + q.id + '?api-version=7.1';
  const result = await request('Azure DevOps', url, {
    headers: { Authorization: 'Basic ' + btoa(':' + env.AZURE_PAT.trim()), Accept: 'application/json' }
  });
  if (result?.queryType !== 'flat' || !Array.isArray(result.workItems) ||
      result.workItems.some(item => !validId(item?.id))) {
    throw new Error('Verifica che la query restituisca un elenco semplice di ticket.');
  }
  return [...new Set(result.workItems.map(item => item.id))];
}

async function fetchTitles(env, organization, ids) {
  const titles = new Map();
  const url = 'https://dev.azure.com/' + encodeURIComponent(organization) + '/_apis/wit/workitemsbatch?api-version=7.1';
  try {
    const result = await request('Azure DevOps', url, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + btoa(':' + env.AZURE_PAT.trim()), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, fields: ['System.Title'], errorPolicy: 'Omit' })
    });
    for (const item of result.value) {
      const title = item?.fields?.['System.Title'];
      if (typeof title === 'string') titles.set(item.id, title
        .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ').trim().replace(/(?:[a-z]+:\/\/|www\.)\S+/gi, '[URL]'));
    }
  } catch { /* I titoli sono facoltativi. Se Azure non risponde, restano gli ID. */ }
  return titles;
}

async function digest(env, groups, notice = '') {
  if (!groups.length) return { text: notice };
  const showTitles = env.SHOW_TITLES === 'true';
  const showLinks = env.SHOW_LINKS === 'true';
  let text = (notice ? notice + '\n\n' : '') + '🎫 Nuovi ingressi';
  const entities = [];
  const budget = Math.floor((4096 - text.length) / groups.length);

  // Ripartisci lo spazio fra le query prima di chiedere i titoli ad Azure.
  const blocks = groups.map(group => {
    const header = '\n\n' + group.alias + ' (' + group.ids.length + ')\n';
    const room = budget - header.length - 2;
    const cap = showLinks ? Math.floor(100 / groups.length) : Infinity;
    const limit = showTitles ? Math.min(cap, Math.max(1, Math.floor(room / 65))) : cap;
    const ids = [];
    let remaining = room;
    for (const id of group.ids) {
      remaining -= String(id).length + 1 + (ids.length ? 2 : 0);
      if (remaining < 0 || ids.length >= limit) break;
      ids.push(id);
    }
    return { group, header, room, ids };
  });
  const titles = showTitles
    ? await fetchTitles(env, groups[0].organization, [...new Set(blocks.flatMap(b => b.ids))])
    : new Map();

  for (const { group, header, room, ids } of blocks) {
    text += header;
    for (const [i, id] of ids.entries()) {
      if (i) text += titles.size ? '\n' : '  ';
      const label = '#' + id;
      if (showLinks) {
        const path = encodeURIComponent(group.organization) + '/' + encodeURIComponent(group.project);
        entities.push({ type: 'text_link', offset: text.length, length: label.length,
          url: 'https://dev.azure.com/' + path + '/_workitems/edit/' + id });
      }
      text += label;
      const title = titles.get(id);
      const width = Math.min(120, Math.floor(room / ids.length) - label.length - 4);
      if (title && width > 1) {
        const line = title.length <= width ? title : title.slice(0, width - 1).replace(/[\ud800-\udbff]$/, '') + '…';
        text += ' — ' + line;
      }
    }
    if (ids.length < group.ids.length) text += ' …';
  }
  return entities.length ? { text, entities } : { text };
}

// Un solo controllo alla volta, anche con due eventi cron sovrapposti.
// La scadenza libera il database se il runtime interrompe il Worker.
async function withState(env, run) {
  const db = env.DB;
  await db.prepare('CREATE TABLE IF NOT EXISTS watcher (' +
    'id INTEGER PRIMARY KEY, lease INTEGER NOT NULL, data TEXT NOT NULL)').run();
  const now = Date.now(), lease = now + 15 * 60 * 1000;
  const row = await db.prepare(
    "INSERT INTO watcher(id, lease, data) VALUES (1, ?, '{}') " +
    "ON CONFLICT(id) DO UPDATE SET lease=excluded.lease WHERE watcher.lease <= ? RETURNING data"
  ).bind(lease, now).first();
  if (!row) return;
  try {
    const state = JSON.parse(row.data);
    let persisted = row.data;
    if (!state.snapshots) {
      // Migrazione facoltativa dalla versione KV. Non scrivere più nel vecchio namespace.
      const legacy = await env.STATE?.get('telegram-chat');
      if (legacy != null) {
        if (!validId(Number(legacy))) throw new Error('Chat KV non valida.');
        state.chat = Number(legacy);
      }
      state.snapshots = await env.STATE?.get('snapshots', 'json') ?? {};
      state.pending = {};
    }
    const save = async () => {
      const data = JSON.stringify(state);
      if (data === persisted) return;
      const result = await db.prepare('UPDATE watcher SET data=? WHERE id=1 AND lease=?')
        .bind(data, lease).run();
      if (result.meta.changes !== 1) throw new Error('Controllo scaduto. Stato D1 non salvato.');
      persisted = data;
    };
    await run(state, save);
  } finally {
    await db.prepare('UPDATE watcher SET lease=0 WHERE id=1 AND lease=?').bind(lease).run();
  }
}

const maxAttempts = 3;
const retryDue = (issue, time) => issue && issue.attempts < maxAttempts && time >= issue.next;

async function scan(env, queries, state, time, seeded, full) {
  const failures = [];
  let attempted = seeded.size > 0;
  for (const [i, q] of queries.entries()) {
    if (seeded.has(q.id)) continue; // /add ha già eseguito la prima lettura in questo ciclo.
    const previous = state.issues[q.id];
    if (!full && !retryDue(previous, time)) continue;
    if (full && previous && time < previous.next) continue;
    attempted = true;
    let ids;
    try { ids = await readIds(env, q); } catch (error) {
      failures.push('Query ' + (i + 1) + ' — ' + error.message);
      state.issues[q.id] = {
        status: error.status, network: error.network,
        attempts: Math.min(maxAttempts, (previous?.attempts ?? 0) + 1),
        next: nextAttempt(time, error.retryAfter)
      };
      continue;
    }
    delete state.issues[q.id];
    const before = state.snapshots[q.id];
    // Memorizza anche le uscite. La consegna dei nuovi ingressi è indipendente.
    state.snapshots[q.id] = ids;
    if (before === undefined) continue;
    const known = new Set(before);
    const added = ids.filter(id => !known.has(id));
    if (added.length) state.pending[q.id] = [...new Set([...(state.pending[q.id] ?? []), ...added])];
  }
  if (attempted) {
    state.lastAttempt = time;
    if (!Object.keys(state.issues).length) state.lastSuccess = time;
  }
  const expiry = env.PAT_EXPIRES_ON;
  if (expiry && new Date(time).toISOString().slice(0, 10) >= expiry && state.reminded !== expiry) {
    state.warnDate = expiry;
    state.reminded = expiry;
  }
  if (state.warnDate !== expiry) delete state.warnDate;
  return failures;
}

const httpCode = issue => issue.status ? ' · HTTP ' + issue.status : '';

// Raggruppa le cause per lasciare spazio a tutti e 40 gli alias anche con caratteri Unicode.
function issueDetails(queries, issues, showAttempts) {
  const causes = new Map();
  for (const q of queries) {
    const issue = issues[q.id];
    if (!issue) continue;
    const reason = diagnosis(issue);
    if (!causes.has(reason)) causes.set(reason, []);
    const progress = showAttempts ? ' · ' + issue.attempts + '/' + maxAttempts : '';
    causes.get(reason).push('• ' + q.alias + httpCode(issue) + progress);
  }
  return [...causes].map(([reason, lines]) => reason + '\n' + lines.join('\n')).join('\n\n');
}

function healthChanges(queries, {issues, reported}) {
  const down = queries.filter(q => issues[q.id]?.attempts === maxAttempts && !reported[q.id]);
  const restored = queries.filter(q => reported[q.id] && !issues[q.id]);
  const lines = [];
  const next = {...reported};
  if (down.length) {
    lines.push('⚠️ Lettura fallita dopo ' + maxAttempts + ' tentativi\n' + issueDetails(down, issues, false));
    for (const q of down) next[q.id] = true;
  }
  if (restored.length) {
    lines.push('✅ Lettura ripristinata dopo almeno ' + maxAttempts + ' errori consecutivi\n' +
      restored.map(q => '• ' + q.alias).join('\n'));
    for (const q of restored) delete next[q.id];
  }
  return {text: lines.join('\n\n'), next};
}

function statusText(state, total, delivering) {
  const utc = ms => ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'mai';
  const lines = [
    '📋 Stato Azure Boards',
    'Ultimo controllo · ' + utc(state.lastAttempt),
    'Ultimo successo completo · ' + utc(state.lastSuccess),
    'Query configurate · ' + total + ' · Query in errore · ' + state.errors
  ];
  if (state.uncertainAt) lines.push('⚠️ Ultima consegna incerta · ' + utc(state.uncertainAt) + '. Nessun reinvio automatico.');
  if (!delivering) {
    const count = Object.values(state.pending).reduce((n, ids) => n + ids.length, 0);
    if (count) lines.push('Ingressi in attesa di conferma · ' + count);
  }
  return lines.join('\n');
}

function clearDelivery(state) {
  state.pending = {};
  delete state.warnDate;
  delete state.sending;
}

async function tick(env, config, time, state, save) {
  // Se il processo si è interrotto dopo la prenotazione, Telegram potrebbe aver già consegnato.
  if (state.sending) {
    state.uncertainAt = state.sending;
    clearDelivery(state);
  }
  let requests = [], pollError;
  try { requests = await commands(env, state, time); } catch (error) { pollError = error; }
  if (!state.chat) {
    await save();
    if (pollError) throw pollError;
    return;
  }

  state.issues ??= {};
  state.reported ??= {};
  delete state.denied;
  delete state.warnAccess;
  const {queries, seeded, reply} = await manageQueries(env, config, state, requests);
  // Una lettura per fascia di mezz'ora, anche se il primo tick della fascia salta.
  const slot = Math.floor(time / 1800000);
  const forced = requests.includes('/check');
  const full = forced || state.slot === undefined || slot > state.slot;
  const due = full || Object.values(state.issues).some(issue => retryDue(issue, time));
  /** @type {{payload: Awaited<ReturnType<typeof digest>>, alert?: boolean, reported?: Record<string, boolean>}[]} */
  const packets = [];
  // Ogni blocco entra in un messaggio. Aggiungerlo in coda conserva gli offset dei link.
  function append(text, reported) {
    if (!text) return;
    let packet = packets.at(-1);
    if (packet && packet.payload.text.length + text.length + 2 <= 4096) {
      packet.payload.text += '\n\n' + text;
    } else {
      packet = {payload: {text}};
      packets.push(packet);
    }
    if (reported) {
      packet.reported = reported;
      packet.alert = true;
    }
  }
  let failures = [];
  if (due) {
    failures = await scan(env, queries, state, time, seeded, full);
    if (full) state.slot = Math.max(slot, state.slot ?? slot);
    const groups = [];
    for (const q of queries) {
      if (state.pending[q.id]?.length) groups.push({...q, ids: state.pending[q.id]});
    }
    if (groups.length || state.warnDate) {
      const expiry = state.warnDate ? '⏰ Scadenza PAT impostata al ' + state.warnDate + ' UTC. Rinnova il token e aggiorna la data.' : '';
      packets.push({payload: await digest(env, groups, expiry), alert: true});
    }
    const health = healthChanges(queries, state);
    append(health.text, health.next);
  }
  state.errors = Object.keys(state.issues).length;
  if (forced && queries.length) {
    const message = 'Controllo completato · ' + (queries.length - state.errors) + '/' + queries.length + ' query riuscite.';
    append(message + (state.errors ? ' Dettagli in /status.' : !Object.keys(state.pending).length ? ' Nessun nuovo ingresso.' : ''));
  }
  if (forced && !queries.length) append('Nessuna query configurata. Usa /add Nome query URL.');
  if (requests.includes('/status')) {
    append(statusText(state, queries.length, due));
    append(issueDetails(queries, state.issues, true));
  }
  append(reply);

  if (!packets.length) await save();
  for (const [i, {payload, alert, reported}] of packets.entries()) {
    if (i) await new Promise(resolve => setTimeout(resolve, 1100));
    // Salva ID, cursore e tentativo prima del POST. Solo un rifiuto esplicito è ripetibile.
    const previous = state.reported;
    if (reported) state.reported = reported;
    if (alert) state.sending = time;
    await save();
    try {
      await telegram(env, 'sendMessage', {
        chat_id: state.chat, ...payload, protect_content: true,
        link_preview_options: {is_disabled:true}
      });
    } catch (error) {
      if (alert && error.rejected) {
        delete state.sending;
        state.reported = previous;
        await save();
      }
      throw error;
    }
    if (alert) {
      clearDelivery(state);
      await save();
    }
  }
  if (pollError) throw pollError;
  if (failures.length) throw new Error(failures.join(' | '));
}

export default {
  async scheduled(event, env) {
    const config = configuration(env);
    await withState(env, (state, save) => tick(env, config, event.scheduledTime, state, save));
  }
};
