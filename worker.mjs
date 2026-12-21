// Cloudflare Worker per Azure Boards. Solo trigger pianificato, nessun accesso HTTP.
// KV: STATE. Secrets: QUERIES, AZURE_PAT, TELEGRAM_TOKEN, PAIR_CODE (prima attivazione).

const guid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validId = n => Number.isSafeInteger(n) && n > 0;
const segment = s => typeof s === 'string' && s.length > 0 && s.length <= 256 &&
  s.trim() === s && s !== '.' && s !== '..' && !/[\\/\x00-\x1f\x7f]/.test(s);

function configuration(env) {
  if (!env.STATE || !env.AZURE_PAT?.trim() || !/^\d+:[a-zA-Z0-9_-]+$/.test(env.TELEGRAM_TOKEN ?? '')) {
    throw new Error('Verifica STATE, AZURE_PAT e TELEGRAM_TOKEN.');
  }
  let queries;
  try { queries = JSON.parse(env.QUERIES); } catch { /* Errore generico senza dati privati. */ }
  if (!Array.isArray(queries) || !queries.length || queries.length > 40) {
    throw new Error('QUERIES deve contenere da 1 a 40 query in formato JSON.');
  }
  const ids = new Set(), aliases = new Set();
  for (const [i, q] of queries.entries()) {
    if (!segment(q?.organization) || !segment(q.project) ||
        q.organization.toLowerCase() !== queries[0].organization.toLowerCase() ||
        typeof q.alias !== 'string' || !/^[\p{L}\p{N} _-]{1,32}$/u.test(q.alias) ||
        !q.alias.trim() || typeof q.id !== 'string' || !guid.test(q.id) ||
        ids.has(q.id.toLowerCase()) || aliases.has(q.alias.trim().toLowerCase())) {
      throw new Error('QUERIES contiene una voce non valida o duplicata in posizione ' + (i + 1));
    }
    q.id = q.id.toLowerCase();
    q.alias = q.alias.trim();
    ids.add(q.id);
    aliases.add(q.alias.toLowerCase());
  }
  return queries;
}

// Non propagare mai errori di rete grezzi. L'URL di Telegram contiene il token.
async function request(service, url, init) {
  let response;
  try {
    // Non inoltrare le credenziali a un URL di reindirizzamento. Anche i 3xx falliscono sotto.
    response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error(service + ' non raggiungibile o richiesta scaduta.');
  }
  if (!response.ok) {
    throw new Error(service + ' HTTP ' + response.status);
  }
  try { return await response.json(); } catch {
    throw new Error(service + ' ha restituito una risposta non valida.');
  }
}

async function telegram(env, method, body) {
  const result = await request('Telegram', 'https://api.telegram.org/bot' + env.TELEGRAM_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (result?.ok !== true) throw new Error('Telegram ha rifiutato la richiesta.');
  return result.result;
}

async function privateChat(env) {
  const saved = await env.STATE.get('telegram-chat');
  if (saved !== null) {
    if (!validId(Number(saved))) throw new Error('ID della chat salvata non valido.');
    return Number(saved);
  }
  if (!/^[a-f0-9]{32}$/.test(env.PAIR_CODE ?? '')) {
    throw new Error('Manca un PAIR_CODE valido per il primo abbinamento.');
  }
  const updates = await telegram(env, 'getUpdates', { allowed_updates: ['message'], limit: 100 });
  const matches = new Set();
  for (const { message } of updates) {
    if (message?.chat?.type === 'private' && validId(message.chat.id) &&
        message.from?.id === message.chat.id && message.text === '/start ' + env.PAIR_CODE) {
      matches.add(message.chat.id);
    }
  }
  if (matches.size !== 1) throw new Error('Abbinamento non trovato o ambiguo. Verifica il comando privato /start.');
  const [chat] = matches;
  await env.STATE.put('telegram-chat', String(chat));
  return chat;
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

function summary(groups) {
  const heading = '🎫 Nuovi ingressi';
  // Riserviamo spazio a ciascuna query anche quando arrivano molti ticket insieme.
  const budget = Math.floor((4096 - heading.length) / groups.length) - 2;
  const blocks = groups.map(({ alias, ids }) => {
    let text = alias + ' (' + ids.length + ')\n';
    for (let i = 0; i < ids.length; i++) {
      const piece = (i ? '  ' : '') + '#' + ids[i];
      if (text.length + piece.length + 2 > budget) return text + ' …';
      text += piece;
    }
    return text;
  });
  return [heading, ...blocks].join('\n\n');
}

async function check(env) {
  const queries = configuration(env);
  const chat = await privateChat(env);
  const previous = await env.STATE.get('snapshots', 'json') ?? {};
  const next = {}, groups = [], failures = [];
  let changed = false;
  for (const [i, q] of queries.entries()) {
    const before = previous[q.id];
    if (before !== undefined) next[q.id] = before;
    let ids;
    try { ids = await readIds(env, q); } catch (error) {
      failures.push('Query ' + (i + 1) + ' — ' + error.message);
      continue; // Una lettura fallita non equivale a zero risultati.
    }
    if (before === undefined) {
      next[q.id] = ids; // Prima lettura valida della singola query, anche se vuota.
      changed = true;
      continue;
    }
    const known = new Set(before);
    const added = ids.filter(id => !known.has(id));
    if (added.length || before.length !== ids.length) {
      changed = true;
      next[q.id] = ids;
    }
    if (added.length) groups.push({ alias: q.alias, ids: added });
  }

  if (groups.length) {
    await telegram(env, 'sendMessage', {
      chat_id: chat, text: summary(groups), protect_content: true,
      link_preview_options: { is_disabled: true }
    });
  }
  // Solo dopo la conferma di Telegram. Se fallisce, il confronto sarà ripetuto.
  if (changed || Object.keys(previous).length !== Object.keys(next).length) {
    await env.STATE.put('snapshots', JSON.stringify(next));
  }
  if (failures.length) throw new Error(failures.join(' | '));
}

export default {
  async scheduled(_event, env) {
    await check(env);
  }
};
