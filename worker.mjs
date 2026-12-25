// Cloudflare Worker per Azure Boards. Solo trigger pianificato, nessun accesso HTTP.
// D1: DB. Secrets: QUERIES, AZURE_PAT, TELEGRAM_TOKEN, PAIR_CODE (prima attivazione).

// Messaggi del bot ed errori nei log. BOT_LANGUAGE=it sceglie l'italiano, altrimenti inglese.
const texts = {
  en: {
    checkSettings: 'Check DB, AZURE_PAT and TELEGRAM_TOKEN.',
    badExpiry: 'PAT_EXPIRES_ON needs a valid date in YYYY-MM-DD format.',
    badQueries: 'QUERIES must contain the organization or a JSON array of 1 to 40 queries.',
    badQuery: n => 'QUERIES has an invalid or duplicate entry at position ' + n,
    unreachable: service => service + ' is unreachable or the request timed out.',
    badResponse: service => service + ' returned an invalid response.',
    unconfirmed: 'Telegram did not confirm the request.',
    noPairCode: 'A valid PAIR_CODE is missing for the first pairing.',
    badUpdates: 'Invalid Telegram updates.',
    notFlatError: 'Check that the query returns a flat list of work items.',
    badItem: 'Invalid work item.',
    badChat: 'Invalid KV chat.',
    leaseLost: 'The check expired. D1 state was not saved.',
    network: 'Network error or timeout',
    http401: 'Authentication rejected. Check that the PAT is valid',
    http403: 'Access denied. Check permissions and company policies',
    http404: 'Query not found or not accessible',
    http429: 'Request limit reached',
    http5xx: 'Temporary Azure error',
    http4xx: 'Request rejected by Azure',
    http3xx: 'Unexpected redirect',
    unexpected: 'Unexpected response from Azure',
    notFlat: 'Check that the query returns a flat list',
    descUsage: 'Use /desc on or /desc off followed by the exact alias shown by /list.',
    descOn: alias => 'Descriptions are on for “' + alias + '”. You will get the full text and images of new items.',
    descOff: alias => 'Descriptions are off for “' + alias + '”. You will only get the alert.',
    removeUsage: 'Use /remove followed by the exact alias shown by /list.',
    fixedQuery: 'This is a fixed query. Edit QUERIES on Cloudflare to remove it.',
    removed: alias => 'Stopped watching “' + alias + '”.',
    addUsage: 'Use /add Query name URL with the dev.azure.com link of your organization. Never send tokens in chat.',
    duplicate: 'That query or alias already exists. Check /list and any overlap with fixed queries.',
    limit: 'You have reached the limit of 40 queries. Check /list.',
    notAdded: reason => 'Query not added. ' + reason + '.',
    added: (alias, count) => '✅ Added “' + alias + '”. Items already present · ' + count + '.\n' +
      'Do you also want the description of new items? /desc on ' + alias,
    noQueries: 'No queries. Use /add Query name URL.',
    withDescription: ' · with description',
    newItems: '🎫 New items',
    externalImage: url => '[External image: ' + url + ']',
    unsupportedImage: '[Unsupported image]',
    imageName: 'image.png',
    noDescription: 'No description.',
    imageRefused: ' · Image rejected by Telegram. Open it on Azure DevOps.',
    imageSize: ' · Image empty or over 20 MB. Open it on Azure DevOps.',
    imageFailed: code => ' · Image not available' + code + '. Open it on Azure DevOps.',
    descriptionFailed: reason => 'Description not available. ' + reason + '.',
    down: n => '⚠️ Read failed after ' + n + ' attempts',
    restored: n => '✅ Reads restored after at least ' + n + ' consecutive errors',
    never: 'never',
    statusTitle: '📋 Azure Boards status',
    lastCheck: 'Last check · ',
    lastSuccess: 'Last fully successful check · ',
    totals: (total, errors) => 'Configured queries · ' + total + ' · Failing queries · ' + errors,
    uncertain: when => '⚠️ Last uncertain delivery · ' + when + '. It is not resent automatically.',
    descriptionsLeft: 'Descriptions to deliver · ',
    unconfirmedItems: 'New items awaiting confirmation · ',
    expiry: date => '⏰ PAT expiration set to ' + date + ' UTC. Renew the token and update the date.',
    checkDone: (ok, total) => 'Check completed · ' + ok + '/' + total + ' queries succeeded.',
    seeStatus: ' Details in /status.',
    nothingNew: ' No new items.',
    noneConfigured: 'No queries configured. Use /add Query name URL.'
  },
  it: {
    checkSettings: 'Verifica DB, AZURE_PAT e TELEGRAM_TOKEN.',
    badExpiry: 'PAT_EXPIRES_ON richiede una data valida nel formato AAAA-MM-GG.',
    badQueries: 'QUERIES deve contenere l’organizzazione o da 1 a 40 query in formato JSON.',
    badQuery: n => 'QUERIES contiene una voce non valida o duplicata in posizione ' + n,
    unreachable: service => service + ' non raggiungibile o richiesta scaduta.',
    badResponse: service => service + ' ha restituito una risposta non valida.',
    unconfirmed: 'Telegram non ha confermato la richiesta.',
    noPairCode: 'Manca un PAIR_CODE valido per il primo abbinamento.',
    badUpdates: 'Aggiornamenti Telegram non validi.',
    notFlatError: 'Verifica che la query restituisca un elenco semplice di ticket.',
    badItem: 'Ticket non valido.',
    badChat: 'Chat KV non valida.',
    leaseLost: 'Controllo scaduto. Stato D1 non salvato.',
    network: 'Errore di rete o timeout',
    http401: 'Autenticazione rifiutata. Verifica la validità del PAT',
    http403: 'Accesso negato. Verifica permessi e regole aziendali',
    http404: 'Query non trovata o non accessibile',
    http429: 'Limite di richieste raggiunto',
    http5xx: 'Errore temporaneo di Azure',
    http4xx: 'Richiesta rifiutata da Azure',
    http3xx: 'Reindirizzamento inatteso',
    unexpected: 'Risposta inattesa di Azure',
    notFlat: 'Verifica che la query restituisca un elenco semplice',
    descUsage: 'Usa /desc on oppure /desc off seguito dall’alias esatto indicato da /list.',
    descOn: alias => 'Descrizione attiva per «' + alias + '». Riceverai testo completo e immagini dei nuovi ticket.',
    descOff: alias => 'Descrizione disattivata per «' + alias + '». Riceverai solo l’avviso.',
    removeUsage: 'Usa /remove seguito dall’alias esatto indicato da /list.',
    fixedQuery: 'Query fissa. Modifica QUERIES su Cloudflare per rimuoverla.',
    removed: alias => 'Monitoraggio interrotto per «' + alias + '».',
    addUsage: 'Usa /add Nome query URL con il link dev.azure.com della tua organizzazione. Niente token in chat.',
    duplicate: 'Query o alias già presente. Controlla /list e le eventuali sovrapposizioni con le query fisse.',
    limit: 'Raggiunto il limite di 40 query. Controlla /list.',
    notAdded: reason => 'Query non aggiunta. ' + reason + '.',
    added: (alias, count) => '✅ Aggiunta «' + alias + '». Ticket già presenti · ' + count + '.\n' +
      'Vuoi anche la descrizione dei nuovi ticket? /desc on ' + alias,
    noQueries: 'Nessuna query. Usa /add Nome query URL.',
    withDescription: ' · con descrizione',
    newItems: '🎫 Nuovi ingressi',
    externalImage: url => '[Immagine esterna: ' + url + ']',
    unsupportedImage: '[Immagine non supportata]',
    imageName: 'immagine.png',
    noDescription: 'Nessuna descrizione.',
    imageRefused: ' · Immagine rifiutata da Telegram. Aprila su Azure DevOps.',
    imageSize: ' · Immagine vuota o oltre 20 MB. Aprila su Azure DevOps.',
    imageFailed: code => ' · Immagine non disponibile' + code + '. Aprila su Azure DevOps.',
    descriptionFailed: reason => 'Descrizione non disponibile. ' + reason + '.',
    down: n => '⚠️ Lettura fallita dopo ' + n + ' tentativi',
    restored: n => '✅ Lettura ripristinata dopo almeno ' + n + ' errori consecutivi',
    never: 'mai',
    statusTitle: '📋 Stato Azure Boards',
    lastCheck: 'Ultimo controllo · ',
    lastSuccess: 'Ultimo successo completo · ',
    totals: (total, errors) => 'Query configurate · ' + total + ' · Query in errore · ' + errors,
    uncertain: when => '⚠️ Ultima consegna incerta · ' + when + '. Nessun reinvio automatico.',
    descriptionsLeft: 'Descrizioni in consegna · ',
    unconfirmedItems: 'Ingressi in attesa di conferma · ',
    expiry: date => '⏰ Scadenza PAT impostata al ' + date + ' UTC. Rinnova il token e aggiorna la data.',
    checkDone: (ok, total) => 'Controllo completato · ' + ok + '/' + total + ' query riuscite.',
    seeStatus: ' Dettagli in /status.',
    nothingNew: ' Nessun nuovo ingresso.',
    noneConfigured: 'Nessuna query configurata. Usa /add Nome query URL.'
  }
};
// La lingua dipende solo dalla configurazione, uguale per tutte le esecuzioni dello stesso Worker.
let words = texts.en;

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validAlias = s => typeof s === 'string' && /^[\p{L}\p{N} _-]{1,32}$/u.test(s) && s.trim().length > 0;
const folded = s => s.trim().toLowerCase();
const validId = n => Number.isSafeInteger(n) && n > 0;
const segment = s => typeof s === 'string' && s.length > 0 && s.length <= 256 &&
  s.trim() === s && s !== '.' && s !== '..' && !/[\\/\x00-\x1f\x7f]/.test(s);

function configuration(env) {
  if (!env.DB || !env.AZURE_PAT?.trim() || !/^\d+:[a-zA-Z0-9_-]+$/.test(env.TELEGRAM_TOKEN ?? '')) {
    throw new Error(words.checkSettings);
  }
  const date = env.PAT_EXPIRES_ON;
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date)) {
    throw new Error(words.badExpiry);
  }
  let queries;
  try { queries = JSON.parse(env.QUERIES); } catch { /* Errore generico senza dati privati. */ }
  if (typeof queries?.organization === 'string' && Object.keys(queries).length === 1 &&
      /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/i.test(queries.organization)) {
    return {organization: queries.organization, fixed: []};
  }
  if (!Array.isArray(queries) || !queries.length || queries.length > 40) {
    throw new Error(words.badQueries);
  }
  const ids = new Set(), aliases = new Set();
  for (const [i, q] of queries.entries()) {
    if (!segment(q?.organization) || !segment(q.project) ||
        q.organization.toLowerCase() !== queries[0].organization.toLowerCase() ||
        !validAlias(q.alias) || typeof q.id !== 'string' || !guid.test(q.id) ||
        ids.has(q.id.toLowerCase()) || aliases.has(folded(q.alias))) {
      throw new Error(words.badQuery(i + 1));
    }
    q.id = q.id.toLowerCase();
    q.alias = q.alias.trim();
    ids.add(q.id);
    aliases.add(q.alias.toLowerCase());
  }
  return {organization: queries[0].organization, fixed: queries};
}

// Non propagare mai errori di rete grezzi. L'URL di Telegram contiene il token.
async function request(service, url, init, read = response => response.json()) {
  let response;
  try {
    // Non inoltrare le credenziali a un URL di reindirizzamento. Anche i 3xx falliscono sotto.
    response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  } catch {
    throw Object.assign(new Error(words.unreachable(service)), {network: true});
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
  try { return await read(response); } catch {
    throw Object.assign(new Error(words.badResponse(service)), {status});
  }
}

// Il codice HTTP ha precedenza sul formato della risposta. Anche un 503 può essere HTML.
function diagnosis({status, network}) {
  if (network) return words.network;
  if (status === 401) return words.http401;
  if (status === 403) return words.http403;
  if (status === 404) return words.http404;
  if (status === 429) return words.http429;
  if (status === 408 || status >= 500) return words.http5xx;
  if (status >= 400) return words.http4xx;
  if (status >= 300) return words.http3xx;
  if (status) return words.unexpected;
  return words.notFlat;
}

function nextAttempt(time, retryAfter) {
  const nextMinute = (Math.floor(time / 60000) + 1) * 60000;
  if (!retryAfter) return nextMinute;
  // La risposta può arrivare ben dopo l'orario pianificato del cron.
  const until = /^\d+(?:\.\d+)?$/.test(retryAfter)
    ? Date.now() + Math.ceil(Number(retryAfter) * 1000) : Date.parse(retryAfter);
  return Number.isSafeInteger(until) ? Math.max(nextMinute, until) : nextMinute;
}

// Un FormData viaggia come multipart e trasporta le immagini. Il resto è JSON.
async function telegram(env, method, body) {
  const upload = body instanceof FormData;
  const result = await request('Telegram', 'https://api.telegram.org/bot' + env.TELEGRAM_TOKEN + '/' + method, {
    method: 'POST',
    headers: upload ? {} : { 'Content-Type': 'application/json' },
    body: upload ? body : JSON.stringify(body)
  });
  if (result?.ok !== true) {
    throw Object.assign(new Error(words.unconfirmed), {rejected: result?.ok === false});
  }
  return result.result;
}

async function commands(env, state, time) {
  if (!state.chat && !/^[a-f0-9]{32}$/.test(env.PAIR_CODE ?? '')) {
    throw new Error(words.noPairCode);
  }
  // Gli update scadono dopo 24 ore. Telegram può riassegnare numeri casuali dopo una lunga pausa.
  const offset = time - state.cursorTime < 86400000 ? state.offset : undefined;
  const updates = await telegram(env, 'getUpdates', {allowed_updates: ['message'], limit: 100, offset});
  if (!Array.isArray(updates)) throw new Error(words.badUpdates);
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
    } else if (['/check','/status','/list'].includes(text) || /^\/desc(?:\s|$)/.test(text)) {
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
  const replies = [], seeded = new Set(), asking = new Set();
  let answered = false;
  let queries = activeQueries(config, state);
  for (const text of requests) {
    if (text.startsWith('/desc')) {
      const [, choice, name] = /^\/desc\s+(on|off)\s+(.+)$/i.exec(text) ?? [];
      const q = name && queries.find(item => folded(item.alias) === folded(name));
      if (!q) {
        replies.push(words.descUsage);
        continue;
      }
      answered = true;
      asking.delete(q.alias);
      if (choice.toLowerCase() === 'on') {
        state.descriptions[q.id] = true;
        replies.push(words.descOn(q.alias));
      } else {
        delete state.descriptions[q.id];
        replies.push(words.descOff(q.alias));
      }
    } else if (text.startsWith('/remove')) {
      const alias = folded(text.slice('/remove'.length));
      const q = queries.find(item => folded(item.alias) === alias);
      if (!q) {
        replies.push(words.removeUsage);
      } else if (config.fixed.includes(q)) {
        replies.push(words.fixedQuery);
      } else {
        state.added = state.added.filter(item => item.id !== q.id);
        delete state.snapshots[q.id];
        delete state.pending[q.id];
        delete state.issues[q.id];
        delete state.reported[q.id];
        delete state.descriptions[q.id];
        asking.delete(q.alias);
        queries = activeQueries(config, state);
        replies.push(words.removed(q.alias));
      }
    } else if (text.startsWith('/add')) {
      const q = parseAddition(text, config.organization);
      if (!q) {
        replies.push(words.addUsage);
      } else if (config.fixed.some(item => conflicts(item, q)) ||
        state.added?.some(item => folded(item.organization) === folded(q.organization) && conflicts(item, q))) {
        replies.push(words.duplicate);
      } else if (queries.length >= 40) {
        replies.push(words.limit);
      } else {
        let ids;
        try { ids = await readIds(env, q); } catch (error) {
          replies.push(words.notAdded(diagnosis(error) + httpCode(error)));
          continue;
        }
        state.added ??= [];
        state.added.push(q);
        queries.push(q);
        state.snapshots[q.id] = ids;
        delete state.pending[q.id];
        seeded.add(q.id);
        replies.push(words.added(q.alias, ids.length));
        asking.add(q.alias);
      }
    }
  }
  if (requests.includes('/list')) {
    if (!queries.length) replies.push(words.noQueries);
    for (const [label, items] of [['Cloudflare', config.fixed], ['Telegram', queries.slice(config.fixed.length)]]) {
      if (items.length) replies.push(label + ' (' + items.length + ')\n' + items.map(q => '• ' + q.alias +
        (state.descriptions[q.id] ? words.withDescription : '')).join('\n'));
    }
  }
  // Elimina anche gli invii pendenti appena la query smette di essere monitorata.
  const active = new Set(queries.map(q => q.id));
  for (const map of [state.snapshots, state.pending, state.issues, state.reported, state.descriptions]) {
    for (const id of Object.keys(map)) if (!active.has(id)) delete map[id];
  }
  state.outbox = state.outbox.filter(item => state.descriptions[item.query]);
  // I pulsanti inviano normali comandi. Non serve ricordare a quale domanda risponde un «sì».
  const markup = asking.size ? {
    keyboard: [...asking].map(alias => ['on','off'].map(choice => ({text: '/desc ' + choice + ' ' + alias}))),
    resize_keyboard: true, one_time_keyboard: true
  } : answered ? {remove_keyboard: true} : undefined;
  return {queries, seeded, reply: replies.join('\n'), markup};
}

async function readIds(env, q) {
  const url = 'https://dev.azure.com/' + encodeURIComponent(q.organization) + '/' +
    encodeURIComponent(q.project) + '/_apis/wit/wiql/' + q.id + '?api-version=7.1';
  const result = await request('Azure DevOps', url, {
    headers: { Authorization: 'Basic ' + btoa(':' + env.AZURE_PAT.trim()), Accept: 'application/json' }
  });
  if (result?.queryType !== 'flat' || !Array.isArray(result.workItems) ||
      result.workItems.some(item => !validId(item?.id))) {
    throw new Error(words.notFlatError);
  }
  return [...new Set(result.workItems.map(item => item.id))];
}

const cleanTitle = title => title
  .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
  .replace(/\s+/g, ' ').trim().replace(/(?:[a-z]+:\/\/|www\.)\S+/gi, '[URL]');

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
      if (typeof title === 'string') titles.set(item.id, cleanTitle(title));
    }
  } catch { /* I titoli sono facoltativi. Se Azure non risponde, restano gli ID. */ }
  return titles;
}

async function digest(env, groups, notice = '') {
  if (!groups.length) return { text: notice };
  const showTitles = env.SHOW_TITLES === 'true';
  const showLinks = env.SHOW_LINKS === 'true';
  let text = (notice ? notice + '\n\n' : '') + words.newItems;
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

const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', deg: '°', middot: '·', bull: '•',
  hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  agrave: 'à', egrave: 'è', eacute: 'é', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  Agrave: 'À', Egrave: 'È', Eacute: 'É', Igrave: 'Ì', Ograve: 'Ò', Ugrave: 'Ù'
};
const decode = s => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, dec, hex, name) => {
  if (name) return Object.hasOwn(entities, name) ? entities[name] : all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 31 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ' ';
});

// Dal link si ricava solo il GUID. Il PAT è inviato all'URL ricostruito da fetchImage.
function imagePart(source, organization) {
  const url = decode(source).trim();
  const path = /^https:\/\/(?:dev\.azure\.com\/([^/?#]+)|([a-z0-9-]+)\.visualstudio\.com)\/(?:[^/?#]+\/){0,2}_apis\/wit\/attachments\/([a-f0-9-]{36})(?:\?([^#]*))?/i.exec(url);
  if (!path || folded(path[1] ?? path[2]) !== folded(organization) || !guid.test(path[3])) {
    return /^https?:\/\//i.test(url) ? words.externalImage(url) : words.unsupportedImage;
  }
  const name = new URLSearchParams(path[4]).get('fileName')?.replace(/[^\p{L}\p{N} ._-]/gu, '_').slice(-100);
  return {image: path[3].toLowerCase(), name: name || words.imageName};
}

// Testo e immagini nell'ordine in cui compaiono. Azure salva HTML oppure Markdown.
// I segnaposto usano caratteri di controllo, già esclusi dal testo di partenza.
function descriptionParts(source, organization) {
  const images = [];
  const place = url => {
    const part = imagePart(url, organization);
    if (typeof part === 'string') return part;
    return '\x03' + (images.push(part) - 1) + '\x03';
  };
  let text = source.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/<img\b[^<>]*>/gi, tag => {
      const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
      return src ? place(src[1] ?? src[2] ?? src[3]) : '';
    });
  if (/<\/?(?:div|p|br|span|[uo]l|li|table|h[1-6]|a|b|i|u|strong|em|pre|code|font)\b[^<>]*>/i.test(text)) {
    text = text.replace(/<!--[\s\S]*?-->|<(style|script)\b[^<>]*>[\s\S]*?<\/\1>/gi, '')
      .split(/(<pre\b[^<>]*>[\s\S]*?<\/pre>)/i).map((s, i) => i % 2 ? s : s.replace(/\s+/g, ' ')).join('')
      .replace(/<a\b([^<>]*)>([\s\S]*?)<\/a>/gi, (all, attributes, label) => {
        const url = /\shref\s*=\s*["']((?:https?:|mailto:)[^"']*)["']/i.exec(attributes)?.[1];
        const plain = label.replace(/<[^<>]*>/g, '').trim();
        return !url || plain === url || 'mailto:' + plain === url || plain.includes('\x03') ? label : label + ' (' + url + ')';
      })
      .replace(/<br\b[^<>]*>/gi, '\x02')
      .replace(/<li\b[^<>]*>/gi, '\x01• ')
      .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi, ' | ')
      .replace(/<\/?(?:p|div|tr|table|[uo]l|li|h[1-6]|pre|blockquote)\b[^<>]*>/gi, '\x01')
      .replace(/<\/?[a-z][^<>]*>/gi, '')
      // Un a capo in fondo a un blocco non aggiunge una riga: <div><br></div> è una sola riga vuota.
      .replace(/ *\x02 *(?:\x01 *)?/g, '\n').replace(/ *\x01[ \x01]*/g, '\n');
  } else {
    text = text.replace(/!\[[^[\]\n]{0,500}\]\(<?([^\s()<>]{1,2000})>?(?:[ \t][^()\n]{0,500})?\)/g, (all, url) => place(url));
  }
  return decode(text).replace(/\u00a0/g, ' ').split(/\x03(\d+)\x03/)
    .map((s, i) => i % 2 ? images[Number(s)] : s.split('\n').map(line => line.trimEnd()).join('\n').replace(/\n{3,}/g, '\n\n').trim())
    .filter(Boolean);
}

// Nessun taglio: un testo lungo prosegue nel messaggio successivo.
function splitText(text) {
  const chunks = [];
  while (text.length > 4096) {
    let cut = text.lastIndexOf('\n', 4096);
    if (cut < 2048) cut = text.lastIndexOf(' ', 4096);
    if (cut < 2048) cut = /[\ud800-\udbff]/.test(text[4095]) ? 4095 : 4096;
    chunks.push(text.slice(0, cut).trimEnd());
    text = text.slice(cut).trimStart();
  }
  if (text) chunks.push(text);
  return chunks;
}

const azureRead = env => ({ headers: { Authorization: 'Basic ' + btoa(':' + env.AZURE_PAT.trim()) } });

async function readDescription(env, organization, id) {
  // Senza progetto nel percorso, perché una query può includere ticket di altri progetti.
  const url = 'https://dev.azure.com/' + encodeURIComponent(organization) + '/_apis/wit/workitems/' + id + '?api-version=7.1';
  const result = await request('Azure DevOps', url, azureRead(env));
  if (result?.id !== id || !result.fields) throw new Error(words.badItem);
  const {'System.Title': title, 'System.Description': description, 'Microsoft.VSTS.TCM.ReproSteps': steps} = result.fields;
  // Nei bug il testo sta di solito nei passaggi per riprodurre il problema.
  const parts = [description, steps].filter(s => typeof s === 'string')
    .flatMap(s => descriptionParts(s, organization));
  const header = '📄 #' + id + (typeof title === 'string' ? ' — ' + cleanTitle(title) : '');
  const first = typeof parts[0] === 'string' ? parts.shift() : parts.length ? '' : words.noDescription;
  return [header + (first && '\n\n' + first), ...parts].flatMap(part => typeof part === 'string' ? splitText(part) : part);
}

const maxImage = 20 * 1024 * 1024;

async function fetchImage(env, organization, {image, name}) {
  const url = 'https://dev.azure.com/' + encodeURIComponent(organization) + '/_apis/wit/attachments/' + image + '?api-version=7.1';
  return request('Azure DevOps', url, azureRead(env), async response => {
    // La memoria del Worker è limitata. Oltre la soglia l'immagine resta su Azure.
    if (Number(response.headers.get('content-length')) > maxImage) {
      await response.body?.cancel();
      return null;
    }
    const blob = await response.blob();
    return blob.size && blob.size <= maxImage ? new File([blob], name) : null;
  });
}

async function sendImage(env, chat, file, caption) {
  // sendPhoto accetta fino a 10 MB e non tutti i formati. sendDocument conserva il file originale.
  const photo = file.size <= 10 * 1024 * 1024 && /\.(?:png|jpe?g|webp)$/i.test(file.name);
  for (const [method, field] of [['sendPhoto','photo'], ['sendDocument','document']].slice(photo ? 0 : 1)) {
    const form = new FormData();
    form.set('chat_id', String(chat));
    form.set('caption', caption);
    form.set(field, file, file.name);
    try { return await telegram(env, method, form); } catch (error) {
      if (error.status !== 400 && error.status !== 413) throw error;
    }
  }
  return sendText(env, chat, caption + words.imageRefused);
}

// Senza protect_content, che su Telegram impedisce di copiare testo e immagini.
// Il blocco pre permette di copiare l'intero messaggio con un tocco.
const sendText = (env, chat, text, copyable = false) => telegram(env, 'sendMessage', {
  chat_id: chat, text, link_preview_options: {is_disabled: true},
  ...(copyable && {entities: [{type: 'pre', offset: 0, length: text.length}]})
});

// Consegna le descrizioni in coda entro il budget di richieste del ciclo e riprende dal punto
// raggiunto al minuto successivo. In D1 restano solo gli ID, mai il contenuto dei ticket.
async function deliverDescriptions(env, organization, state, save, time, budget) {
  // Dopo tre letture fallite la consegna prosegue con un avviso al posto del contenuto.
  const postponed = (item, error) => {
    item.attempts = (item.attempts ?? 0) + 1;
    item.next = nextAttempt(time, error.retryAfter);
    return item.attempts < maxAttempts;
  };
  tickets: for (const item of [...state.outbox]) {
    if (item.next > time) continue;
    if (budget < 8) break;
    budget--;
    let parts;
    try { parts = await readDescription(env, organization, item.id); } catch (error) {
      if (postponed(item, error)) continue;
      parts = ['📄 #' + item.id + ' — ' + words.descriptionFailed(diagnosis(error) + httpCode(error))];
      item.part = 0;
    }
    const total = parts.filter(part => part.image).length;
    for (let i = item.part; i < parts.length; i++) {
      if (budget < 7) break tickets;
      const part = parts[i];
      const caption = part.image && '#' + item.id + ' · ' + parts.slice(0, i + 1).filter(p => p.image).length + '/' + total;
      let file, text = part;
      if (part.image) {
        budget--;
        try {
          file = await fetchImage(env, organization, part);
          text = caption + words.imageSize;
        } catch (error) {
          if (postponed(item, error)) continue tickets;
          text = caption + words.imageFailed(httpCode(error));
        }
      }
      // Come per i riepiloghi, salva prima di inviare. Solo un rifiuto esplicito è ripetibile.
      delete item.attempts;
      delete item.next;
      item.part = i + 1;
      await save();
      budget -= file ? 4 : 2;
      await new Promise(resolve => setTimeout(resolve, 1100));
      try {
        await (file ? sendImage(env, state.chat, file, caption) : sendText(env, state.chat, text, !part.image));
      } catch (error) {
        // Un contenuto non valido lo resterebbe anche al prossimo invio e bloccherebbe la coda.
        if (error.rejected && error.status !== 400) item.part = i;
        else state.uncertainAt = time;
        await save();
        throw error;
      }
    }
    state.outbox = state.outbox.filter(other => other !== item);
  }
  await save();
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
        if (!validId(Number(legacy))) throw new Error(words.badChat);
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
      if (result.meta.changes !== 1) throw new Error(words.leaseLost);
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
    lines.push(words.down(maxAttempts) + '\n' + issueDetails(down, issues, false));
    for (const q of down) next[q.id] = true;
  }
  if (restored.length) {
    lines.push(words.restored(maxAttempts) + '\n' +
      restored.map(q => '• ' + q.alias).join('\n'));
    for (const q of restored) delete next[q.id];
  }
  return {text: lines.join('\n\n'), next};
}

function statusText(state, total, delivering) {
  const utc = ms => ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : words.never;
  const lines = [
    words.statusTitle,
    words.lastCheck + utc(state.lastAttempt),
    words.lastSuccess + utc(state.lastSuccess),
    words.totals(total, state.errors)
  ];
  if (state.uncertainAt) lines.push(words.uncertain(utc(state.uncertainAt)));
  if (state.outbox.length) lines.push(words.descriptionsLeft + state.outbox.length);
  if (!delivering) {
    const count = Object.values(state.pending).reduce((n, ids) => n + ids.length, 0);
    if (count) lines.push(words.unconfirmedItems + count);
  }
  return lines.join('\n');
}

function clearDelivery(state) {
  // Le descrizioni seguono il riepilogo. Un ticket presente in più query arriva una volta sola.
  for (const [query, ids] of Object.entries(state.pending)) {
    if (!state.descriptions[query]) continue;
    for (const id of ids) {
      if (!state.outbox.some(item => item.id === id)) state.outbox.push({id, query, part: 0});
    }
  }
  state.pending = {};
  delete state.warnDate;
  delete state.sending;
}

async function tick(env, config, time, state, save) {
  state.descriptions ??= {};
  state.outbox ??= [];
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
  const {queries, seeded, reply, markup} = await manageQueries(env, config, state, requests);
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
      const expiry = state.warnDate ? words.expiry(state.warnDate) : '';
      packets.push({payload: await digest(env, groups, expiry), alert: true});
    }
    const health = healthChanges(queries, state);
    append(health.text, health.next);
  }
  state.errors = Object.keys(state.issues).length;
  if (forced && queries.length) {
    const message = words.checkDone(queries.length - state.errors, queries.length);
    append(message + (state.errors ? words.seeStatus : !Object.keys(state.pending).length ? words.nothingNew : ''));
  }
  if (forced && !queries.length) append(words.noneConfigured);
  if (requests.includes('/status')) {
    append(statusText(state, queries.length, due));
    append(issueDetails(queries, state.issues, true));
  }
  append(reply);
  if (reply && markup) packets.at(-1).payload.reply_markup = markup;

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
  if (state.outbox.length) {
    // Il piano gratuito consente 50 richieste per esecuzione. Conta anche quelle verso D1.
    const used = 9 + (due ? queries.length : 0) + packets.length * 3;
    await deliverDescriptions(env, config.organization, state, save, time, 50 - used);
  }
  if (pollError) throw pollError;
  if (failures.length) throw new Error(failures.join(' | '));
}

export default {
  async scheduled(event, env) {
    words = /^it/i.test(env.BOT_LANGUAGE?.trim() ?? '') ? texts.it : texts.en;
    const config = configuration(env);
    await withState(env, (state, save) => tick(env, config, event.scheduledTime, state, save));
  }
};
