import {readFileSync, writeFileSync} from 'node:fs';

const page = new URL('../Avvio.html', import.meta.url);
const original = readFileSync(page, 'utf8');
const worker = readFileSync(new URL('../worker.mjs', import.meta.url)).toString('base64');
const pattern = /sourceText\('[A-Za-z0-9+/=]+'\)/g;
if (original.match(pattern)?.length !== 1) throw new Error('Blocco Worker non trovato o duplicato.');
writeFileSync(page, original.replace(pattern, "sourceText('" + worker + "')"));
