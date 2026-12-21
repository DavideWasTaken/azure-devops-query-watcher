# Azure Boards su Telegram

[English](README.md) · [Scarica il progetto](https://github.com/DavideWasTaken/azure-devops-query-watcher/archive/refs/heads/main.zip)

Estrai lo ZIP. La guida si apre dal file locale. GitHub mostra il sorgente HTML nella pagina del file.

Apri **Avvio.html** nel browser. La pagina contiene il codice del Worker, prepara l'elenco delle query e genera un codice di abbinamento per la chat privata. Funziona anche senza installare Node.js. Dopo l'attivazione, il controllo si svolge interamente su Cloudflare.

Non incollare il PAT o il token del bot nella guida. Inseriscili come Secret nel tuo account Cloudflare. Prima di procedere con dati aziendali, verifica che sia consentito affidare le credenziali a Cloudflare e inviare alias e ID su Telegram.

## Comportamento

- Il Worker parte ai minuti 00 e 30. Non espone un gestore HTTP.
- Per ogni query, la prima risposta valida diventa il punto di partenza. Un elenco vuoto è valido.
- A ogni controllo confronta gli ID attuali con quelli della lettura precedente della stessa query. Riordini, cambi di stato che lasciano il ticket nella query e uscite non inviano messaggi.
- Se un ID ricompare dopo un'assenza osservata, il bot lo segnala di nuovo. Un passaggio interamente tra due controlli non è rilevabile.
- Per ciascun controllo con ingressi invia un solo messaggio. Lo stesso ticket può apparire sotto più alias. Se il messaggio supererebbe il limite Telegram, ogni gruppo riporta il conteggio e gli ID che entrano nello spazio disponibile.

Esempio di riepilogo

```text
🎫 Nuovi ingressi

Da valutare (2)
#103  #109

Urgenti (1)
#109
```

## Risorse e limiti

| Nome | Uso |
|---|---|
| STATE | Namespace KV dedicato. La chiave telegram-chat contiene l'ID privato e snapshots contiene gli ID correnti per GUID di query. |
| AZURE_PAT | Secret con il permesso Work Items Read in una sola organizzazione Azure DevOps Services. Rinnovalo prima della scadenza. |
| TELEGRAM_TOKEN | Secret del bot dedicato creato con BotFather. Usa un bot senza webhook o altri programmi che consumano gli aggiornamenti. |
| QUERIES | Secret contenente il testo JSON generato dalla guida. Ogni elemento ha alias, organization, project e id. |
| PAIR_CODE | Secret necessario al primo abbinamento. Rimuovilo dopo il primo controllo riuscito. Non condividere il codice di abbinamento. |

Usa query salvate su dev.azure.com di tipo **Flat list of work items**, accessibili al titolare del PAT ed eseguibili tramite [WIQL per ID](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/wiql/query-by-id?view=azure-devops-rest-7.1). Evita macro che richiedono il portale o un contesto di team assente. Le query possono appartenere a progetti diversi della stessa organizzazione. Il PAT può leggere anche altri work item accessibili all'utente.

Il limite configurato è 40 query entro 5 KB complessivi di JSON. Il [piano gratuito](https://developers.cloudflare.com/workers/platform/limits/) limita le chiamate esterne e la CPU. I risultati molto grandi o un alto numero di query possono esaurire i 10 ms di CPU per controllo. Le attese di rete sono escluse. Con 48 controlli al giorno il Worker effettua al massimo una scrittura dello storico per controllo e una per l'abbinamento iniziale, entro le [quote gratuite di KV](https://developers.cloudflare.com/kv/platform/pricing/).

## Diagnosi

Guarda gli esiti di **Trigger Events → View events**. Un errore non invia notifiche Telegram. Evita Workers Traces e qualunque registrazione degli URL delle richieste esterne, perché il token del bot è nel percorso.

- **Abbinamento**. Usa la chat privata del bot nuovo. Invia il comando generato con lo stesso codice salvato nel Secret. Telegram conserva gli [aggiornamenti](https://core.telegram.org/bots/api#getupdates) al massimo 24 ore. Dopo l'abbinamento il Worker usa solo la chat salvata.
- **Azure 401 o 403**. Verifica scadenza, permesso di lettura, organizzazione, accesso alla query ed eventuali restrizioni di rete. Una lettura fallita mantiene l'ultimo elenco valido. Le altre query continuano a essere controllate.
- **Telegram**. Se manca la conferma di invio, lo storico non avanza. Il bot riprova al prossimo controllo per gli ingressi ancora presenti. Se Telegram ha consegnato il messaggio ma la conferma o la scrittura KV falliscono, un messaggio può ripetersi.
- **Cambio elenco**. Sostituisci QUERIES con l'elenco completo aggiornato. Un nuovo GUID parte in silenzio. Modificare i filtri di una query già monitorata può produrre nuovi ingressi al controllo successivo.

## Verifica tecnica

Il file worker.mjs è lo stesso codice incorporato nella guida. Il file wrangler.jsonc serve per la verifica e per chi gestisce il Worker con Wrangler. Usa un solo metodo di pubblicazione per evitare due bot attivi. Per la normale configurazione dal pannello segui soltanto Avvio.html.

Da questa cartella con Node.js 22 o successivo puoi ripetere i test offline.

```sh
node --test test/watcher.test.mjs test/avvio.test.mjs
```

I test usano dati fittizi, senza invii Telegram e senza accesso ad Azure DevOps. Il controllo della distribuzione con Wrangler usa `wrangler deploy --dry-run` e non pubblica il Worker.
