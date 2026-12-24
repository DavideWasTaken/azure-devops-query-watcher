import {test as check} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
for (const [name, lang, organizationError, alias] of [
  ['Avvio.html', 'it', /organizzazione/, 'Bug urgenti'], ['Setup.html', 'en', /organization/, 'Urgent bugs']
]) {
const test = (title, run) => check(name + ': ' + title, run)
const page = new URL('../' + name, import.meta.url)
const markup = existsSync(page) ? readFileSync(page, 'utf8') : ''
const logic = markup.match(/<script id="config">([\s\S]*?)<\/script>/)?.[1]
const getApi = () => {
  assert.ok(logic,'configuratore offline disponibile')
  return Function(logic + '\nreturn {makeSecret, pairCode, sourceText}')()
}
const guid = 'a9110bbc-65b9-4Ea6-b1a0-063000231af5'
const prefix = 'https://dev.azure.com/Contoso/Mio%20progetto/_queries/query/'
const example = {alias:'Attività 1', url:prefix+guid}
test('la modalità Telegram genera QUERIES con il solo nome dell’organizzazione',()=>{
  const {makeSecret} = getApi()
  for (const organization of ['contoso', 'Org-42', '7', 'x'.repeat(50)]) {
    assert.equal(makeSecret(' ' + organization + ' '), JSON.stringify({organization}))
  }
})
test('l’organizzazione deve essere un nome semplice, senza URL o parametri',()=>{
  const {makeSecret} = getApi()
  for (const value of ['', ' ', '-team', 'team-', '_team', 'team.1', 'team 1', 'è', 'a'.repeat(51),
    'https://dev.azure.com/contoso', 'contoso/Backend', 'contoso?x', 'contoso#1', '<script>', 'a\nb']) {
    assert.throws(()=>makeSecret(value), organizationError)
  }
})
test('la guida separa le due configurazioni e mostra i comandi consentiti',()=>{
  const page = markup.split('<script')[0]
  assert.match(page, /<input[^>]*type="radio"[^>]*name="mode"[^>]*id="mode-chat"[^>]*checked/)
  assert.match(page, /<input[^>]*type="radio"[^>]*name="mode"[^>]*id="mode-fixed"/)
  assert.ok(page.includes('id="organization"'))
  assert.ok(page.includes('id="fixed-fields" hidden'))
  for (const command of ['/add', '/list', '/remove ' + alias, '/desc on ' + alias]) {
    assert.ok(page.includes('<code>' + command + '</code>'), command)
  }
})
test('URL salvati e alias, due query, canonicalizzazione',()=>{
  const {makeSecret} = getApi()
  const other = {alias:'Altra_coda-2',url:prefix+guid.slice(0,-1)+'a/?foo=bar#section'}
  const row = {alias:'Attività 1',organization:'Contoso',project:'Mio progetto',id:guid.toLowerCase()}
  assert.equal(makeSecret([example,other]), JSON.stringify([row, {...row,alias:'Altra_coda-2',id:row.id.slice(0,-1)+'a'}]))
})
test('query invalide o ostili',()=>{
  const {makeSecret} = getApi()
  for (const url of ['','https://invalid','https://dev.azure.com.evil.com',prefix+'1',
    example.url.replace('https','http'),example.url.replace('.com','.com.evil.com'),
    example.url.replace('Contoso','%2Fetc'),example.url.replace('Contoso','%5Cetc'),
    example.url.replace('Contoso','..'),example.url.replace('Contoso','.%2e'),
    example.url.replace('Contoso','%00'),example.url.replace('Contoso','%'),
    example.url.replace('Contoso','evil/../Contoso'),example.url.replace('Contoso','evil\\..\\Contoso'),
    example.url.replace('dev.azure.com','hack:pass@dev.azure.com'),
    example.url.replace('dev.azure.com','dev.azure.com:8443'),example.url+'/view']) {
    assert.throws(()=>makeSecret([{...example,url}]),/Query 1/,url)
  }
})
test('alias brevi, senza markup',()=>{
  const {makeSecret} = getApi()
  for (const alias of ['','#pippo','      ','<img>','a'.repeat(33),'a\nb']) {
    assert.throws(()=>makeSecret([{...example,alias}]),/Query 1/,alias)
  }
})
test('da 1 a 40 query, un solo ID per alias, una sola organizzazione',()=>{
  const {makeSecret} = getApi()
  const items = Array.from({length:41},(_,i)=>({alias:'Q'+i,url:prefix+guid.slice(0,-2)+String(i).padStart(2,'0')}))
  assert.throws(()=>makeSecret([]))
  assert.throws(()=>makeSecret(items))
  assert.doesNotThrow(()=>makeSecret(items.slice(0,40)))
  assert.throws(()=>makeSecret([items[0],{...items[1],alias:'q0'}]),/Query 2/)
  assert.throws(()=>makeSecret([items[0],{...items[0],alias:'ABC'}]),/Query 2/)
  assert.throws(()=>makeSecret([items[0],{...items[1],url:items[1].url.replace('Contoso','Other')}]),/Query 2/)
})
test('impedisce di copiare un Secret superiore a 5 KB contando i byte UTF-8',()=>{
  const {makeSecret} = getApi()
  const items = Array.from({length:36},(_,i)=>({
    alias:'Q'+i, url:prefix.replace('Mio%20progetto','è'.repeat(30))+guid.slice(0,-2)+String(i).padStart(2,'0')
  }))
  assert.throws(()=>makeSecret(items),/5 KB/)
})
test('codice di abbinamento',()=>{
  const {pairCode} = getApi()
  const code = pairCode()
  assert.match(code,/^[a-f0-9]{32}$/)
  assert.notEqual(code,pairCode())
  assert.match(logic,/crypto\.getRandomValues/)
})
test('sorgente UTF-8 riprodotto correttamente',()=>{
  const {sourceText} = getApi()
  const snippet = 'const titolo = "Unità 🎨"'
  assert.equal(sourceText(Buffer.from(snippet).toString('base64')), snippet)
})
test('la guida distribuisce esattamente il Worker verificato dai test',()=>{
  const {sourceText} = getApi()
  const encoded = markup.match(/sourceText\('([A-Za-z0-9+/=]+)'\)/)?.[1]
  assert.ok(encoded, 'codice Worker incorporato nella guida')
  const source = readFileSync(new URL('../worker.mjs', import.meta.url), 'utf8')
  assert.equal(sourceText(encoded), source)
})
test('nessuna chiamata di rete, markup dinamico o salvataggio',()=>{
  assert.match(markup,/connect-src 'none'/)
  assert.doesNotMatch(markup,/fetch\(|localStorage|innerHTML|sessionStorage|XMLHttpRequest|<script src=/)
})
test('il pulsante Cloudflare invia solo il riferimento pubblico del progetto',()=>{
  const links = [...markup.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>/g)]
  const deploy = links.filter(([, url]) => new URL(url).hostname === 'deploy.workers.cloudflare.com')
  assert.equal(deploy.length,1)
  const [[tag, url]] = deploy
  assert.equal(url,'https://deploy.workers.cloudflare.com/?url=https://github.com/DavideWasTaken/azure-devops-query-watcher')
  assert.match(tag,/target="_blank"/)
  assert.match(tag,/rel="noopener noreferrer"/)
  assert.doesNotMatch(markup,/\.href\s*=|setAttribute\(['"]href/)
})
test('l’installazione manuale usa D1 e copia il cron dei comandi una volta al minuto',()=>{
  const page = markup.split('<script')[0]
  assert.equal(page.match(/id="cron"[^>]*value="([^"]*)"/)?.[1], '* * * * *')
  assert.ok(page.includes('data-copy="cron"'))
  assert.ok(page.includes('<code>DB</code>'))
  assert.ok(page.includes('D1'))
  assert.doesNotMatch(page,/Workers KV|<code>STATE<\/code>|0,30 \* \* \* \*/)
  for (const setting of ['AZURE_PAT','TELEGRAM_TOKEN','PAIR_CODE','QUERIES','BOT_LANGUAGE','SHOW_TITLES','SHOW_LINKS','PAT_EXPIRES_ON','/status','/check']) {
    assert.ok(page.includes('<code>' + setting + '</code>'), setting)
  }
})
test('la lingua dichiarata è quella della guida',()=>{
  assert.ok(markup.includes('<html lang="' + lang + '">'))
})
}

check('le due guide hanno la stessa struttura e lo stesso codice, cambiano solo i testi',()=>{
  const [it, en] = ['Avvio.html', 'Setup.html'].map(name => readFileSync(new URL('../' + name, import.meta.url), 'utf8'))
  const ids = page => [...page.matchAll(/ (?:id|data-copy|href)="[^"]*"/g)].map(m => m[0])
  assert.deepEqual(ids(en), ids(it))
  // Senza le stringhe tra apici il codice deve coincidere.
  const code = page => page.slice(page.indexOf('<script id="config">')).replace(/'[^'\n]*'/g, "''")
  assert.equal(code(en), code(it))
  const text = en.replace(/sourceText\('[^']+'\)/, '')
  assert.doesNotMatch(text, /[àèéìòù]|\b(?:Copia|Inserisci|query salvata|organizzazione|Scegli|Rimuovi)\b/)
})
