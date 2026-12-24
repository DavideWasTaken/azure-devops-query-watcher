import {readFileSync, writeFileSync} from 'node:fs';

const worker = readFileSync(new URL('../worker.mjs', import.meta.url)).toString('base64');
const pattern = /sourceText\('[A-Za-z0-9+/=]+'\)/g;
for (const name of ['Setup.html', 'Avvio.html']) {
  const page = new URL('../' + name, import.meta.url);
  const original = readFileSync(page, 'utf8');
  if (original.match(pattern)?.length !== 1) throw new Error(name + ': blocco Worker non trovato o duplicato.');
  writeFileSync(page, original.replace(pattern, "sourceText('" + worker + "')"));
}
