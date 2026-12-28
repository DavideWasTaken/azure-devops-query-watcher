# Azure DevOps Query Watcher

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/DavideWasTaken/azure-devops-query-watcher)

[![Test](https://github.com/DavideWasTaken/azure-devops-query-watcher/actions/workflows/test.yml/badge.svg)](https://github.com/DavideWasTaken/azure-devops-query-watcher/actions/workflows/test.yml)
[English](README.md) · [Licenza MIT](LICENSE) · [Scarica lo ZIP](https://github.com/DavideWasTaken/azure-devops-query-watcher/archive/refs/heads/main.zip)

Ricevi un unico riepilogo nella tua chat privata Telegram quando nuovi ticket entrano nelle query salvate di Azure Boards. Un Worker su Cloudflare controlla le query ogni 30 minuti, anche a PC spento.

**Esempio** — Alle 09:00 la query Triage contiene #101 e #102. Alle 09:30 contiene #102 e #103. Il bot segnala #103 anche se il ticket è stato creato la settimana scorsa. Se #103 entra anche in Urgenti, appare sotto entrambi gli alias.

```text
🎫 Nuovi ingressi

Triage (1)
#103

Urgenti (2)
#103  #109
```

La prima lettura valida di ogni query registra i ticket già presenti senza segnalarli come nuovi. Modifiche, riordini e uscite da soli non generano riepiloghi. Se il bot osserva l’uscita di un ticket, ne segnala il successivo rientro. I passaggi avvenuti interamente tra due controlli restano invisibili.

## Avvio rapido

**Usi già D1?** Pubblica solo il nuovo [worker.mjs](worker.mjs) sul Worker esistente. Mantieni lo stesso database, i Secret e il trigger. Se usi KV, segui la [procedura di aggiornamento](#aggiornamento-da-kv). Le versioni senza `BOT_LANGUAGE` scrivevano sempre in italiano: per continuare così imposta `BOT_LANGUAGE` a `it` prima di aggiornare il codice.

1. Crea un bot con [@BotFather](https://t.me/BotFather) tramite `/newbot`. Lascia disattivati i webhook e usa il bot solo per questo Worker.
2. Crea un [PAT di Azure DevOps](https://learn.microsoft.com/it-it/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?view=azure-devops) per una sola organizzazione con **Work Items → Read**. Imposta una scadenza. Scegli query salvate di tipo **elenco semplice** accessibili tramite [API per ID](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/wiql/query-by-id?view=azure-devops-rest-7.1).
3. Estrai lo ZIP e apri **Avvio.html** nel browser. Nella guida offline inserisci solo il nome dell’organizzazione Azure DevOps per aggiungere le query in seguito da Telegram. Per impostare query fisse inserisci gli alias e gli URL delle query salvate. Usa **Copia QUERIES** e **Copia PAIR_CODE**. Tieni aperta la pagina fino all’abbinamento. Se la ricarichi il codice cambia.
4. Premi **Deploy to Cloudflare** in alto. La [procedura guidata](https://developers.cloudflare.com/workers/platform/deploy-buttons/) copia il repository nel tuo account Git e configura un database D1 dedicato con il nome di collegamento `DB`. Inserisci i quattro Secret indicati sotto e completa la pubblicazione. Se manca un campo, aggiungilo come **Secret** in **Settings → Variables and Secrets**. Nella stessa pagina aggiungi la variabile `BOT_LANGUAGE` con valore `it`, di tipo **Text**, per ricevere i messaggi in italiano.
5. Subito prima o dopo la pubblicazione usa **Copia comando** per inviare `/start <PAIR_CODE>` con il tuo codice nella **chat privata con il bot**. Tieni riservato il codice. Dopo la prima esecuzione invia `/status`. Quando il bot risponde, rimuovi il Secret `PAIR_CODE` e salva.

| Secret Cloudflare | Valore |
| --- | --- |
| `AZURE_PAT` | Token in sola lettura di Azure DevOps |
| `TELEGRAM_TOKEN` | Token fornito da BotFather |
| `QUERIES` | Solo l’organizzazione, ad esempio `{"organization":"contoso"}`, oppure l’elenco JSON delle query fisse. Il limite del Secret è 5 KB. |
| `PAIR_CODE` | Codice casuale temporaneo di 32 caratteri esadecimali minuscoli |

[.dev.vars.example](.dev.vars.example) elenca i nomi dei Secret per la configurazione. Inserisci i token solo nei [Secret di Cloudflare](https://developers.cloudflare.com/workers/configuration/secrets/). Tienili fuori da guida, chat, sorgenti, log e segnalazioni GitHub.

**Configurazione manuale** — Segui Avvio.html nel [pannello Cloudflare](https://dash.cloudflare.com/). Pubblica [worker.mjs](worker.mjs), collega un database D1 dedicato come `DB`, aggiungi i Secret e configura un solo [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) con `* * * * *`. Abbina la chat come al punto 5. Il Worker crea automaticamente la tabella `watcher`. Lascia disattivati workers.dev, gli URL di anteprima e Workers Traces.

## Comandi e avvisi

Il Worker verifica i comandi su Telegram ogni minuto senza esporre un indirizzo HTTP pubblico. L’attivazione iniziale del [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) può richiedere fino a 15 minuti. Dopo l’abbinamento il bot risponde solo alla chat privata collegata, di norma entro il minuto successivo. I controlli ordinari su Azure partono ai minuti 00 e 30 di ogni ora.

| Comando | Risultato |
| --- | --- |
| `/status` | Mostra l’ultimo controllo riuscito, le eventuali consegne incerte e, per ogni query in errore, alias, tentativi e problema rilevato. |
| `/check` | Avvia un controllo aggiuntivo e risponde anche quando non ci sono novità. |
| `/add` | Mostra le istruzioni. Aggiungi alias e URL della query salvata per iniziare a monitorarla. |
| `/list` | Elenca tutti gli alias indicando per ciascuno l’origine, Cloudflare o Telegram, e se la descrizione è attiva. |
| `/desc on Bug urgenti` | Per i nuovi ticket di quella query invia anche la descrizione completa con le immagini. `/desc off` torna al solo avviso. |
| `/remove Bug urgenti` | Interrompe il monitoraggio di una query aggiunta dalla chat. La query su Azure resta intatta. |

### Descrizione completa e immagini

Dopo `/add` il bot chiede se vuoi anche la descrizione e mostra due pulsanti che inviano `/desc on` oppure `/desc off`. Finché non la attivi ricevi solo l’avviso. Il comando vale anche per le query già presenti e per quelle fisse.

- La descrizione segue il riepilogo. **Il testo arriva tutto**. Se supera il limite di Telegram prosegue nei messaggi successivi. Per i bug include anche i passaggi per riprodurre il problema.
- **Descrizioni e immagini si possono copiare**, per esempio per incollarle in Claude Code. Ogni messaggio di testo è un blocco unico, così lo copi per intero. I link al suo interno sono testo semplice. A differenza del riepilogo, questi messaggi si possono anche inoltrare e salvare.
- **Le immagini allegate arrivano nell’ordine del testo**, fino a 20 MB ciascuna. Quelle ospitate fuori dalla tua organizzazione Azure DevOps compaiono come link, perché il Worker invia il PAT solo alla tua organizzazione.
- Se i contenuti sono tanti la consegna continua nei minuti successivi, per rispettare le [50 richieste per esecuzione](https://developers.cloudflare.com/workers/platform/limits/) del piano gratuito. `/status` mostra quante descrizioni restano e `/desc off` annulla quelle in coda per la query.
- Un ticket presente in più query con descrizione arriva una volta sola. Se una lettura fallisce tre volte ricevi un avviso al posto del contenuto.

### Variabili di testo facoltative del Worker

| Variabile | Effetto |
| --- | --- |
| `BOT_LANGUAGE` | Lingua dei messaggi del bot. Con `it` sono in italiano, altrimenti in inglese. |
| `SHOW_TITLES` | Con `true` include i titoli disponibili. Disattivata di default. |
| `SHOW_LINKS` | Con `true` rende cliccabili gli ID su Telegram. Disattivata di default. |
| `PAT_EXPIRES_ON` | Usa `YYYY-MM-DD` per ricevere un solo promemoria alla data indicata, in UTC. Aggiorna o rimuovi la data quando rinnovi il PAT. Gli avvisi per le query in errore funzionano anche senza questa data. |

### Se una query monitorata va in errore

Il Worker conserva l’ultimo risultato valido. Riprova solo quella query dopo un minuto e, se serve, dopo un altro minuto. Sono **tre tentativi in totale**, inclusa la prima lettura. Se Azure indica un tempo di attesa con `Retry-After` su HTTP 429 o 503, il Worker lo rispetta. Le altre query proseguono con la cadenza abituale.

Dopo **tre errori consecutivi**, il bot invia un solo avviso Telegram per quella query con alias, causa probabile e codice HTTP, se disponibile. Alla prima lettura valida dopo l’avviso comunica il ripristino. Usa `/status` per seguire i tentativi o `/check` per richiedere un controllo manuale.

| Risposta | Cosa verificare |
| --- | --- |
| 401 | Controlla l’autenticazione, inclusa la validità del PAT. |
| 403 | Verifica i permessi di lettura e le regole dell’organizzazione. |
| 404 | Verifica che la query esista ancora e sia accessibile al titolare del PAT. |
| 203, reindirizzamento o HTML inatteso con stato 2xx | Controlla se interviene una pagina di accesso o un proxy. Questa risposta da sola non dimostra che il PAT sia scaduto. |
| Errore di rete, 429 o 5xx | Il problema può essere temporaneo, anche se il server restituisce HTML. Verifica la connessione, i limiti di richiesta e lo stato del servizio. |

## Elenco delle query

**Da Telegram** — Nella chat privata abbinata invia su una sola riga un alias di 1–32 caratteri (lettere, cifre, spazi, trattini o underscore) seguito dall’URL standard su `dev.azure.com`. Telegram vede l’URL, quindi rimuovi eventuali parametri prima dell’invio.

```text
/add Bug urgenti https://dev.azure.com/contoso/Backend/_queries/query/11111111-2222-4333-8444-555555555555
```

Per ogni nuova query aggiunta con `/add` il bot esegue **una sola verifica**. Se fallisce, controlla il link, i permessi e il formato a elenco semplice, poi ripeti il comando. Se riesce, il bot salva la query e conferma quanti ticket sono già presenti senza segnalarli come nuovi. D1 conserva organizzazione, progetto, GUID e alias anche dopo un riavvio.

Il bot elabora fino a quattro comandi `/add` o `/remove` al minuto. Quelli in più restano in attesa.

**Query fisse** — Gestiscile solo dal Secret `QUERIES` su Cloudflare. Puoi combinare le due modalità per un totale di 40 query della stessa organizzazione. Se aggiungi una query fissa con lo stesso alias o ID di una query già registrata in chat, quella della chat resta sospesa e può riprendere quando rimuovi il conflitto.

Ecco un esempio di Secret con due query fisse.

```json
[
  {"alias":"Triage","organization":"contoso","project":"Backend","id":"11111111-2222-4333-8444-555555555555"},
  {"alias":"Urgenti","organization":"contoso","project":"Mobile","id":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}
]
```

Cambiare l’alias di una query fissa conserva lo storico. Modificare i filtri può far entrare ticket esistenti nei risultati. Rimuovere il trigger sospende sia i controlli sia i comandi.

## Privacy e affidabilità

- Verifica che l’azienda consenta l’uso di Cloudflare e Telegram. Il PAT può leggere altri ticket accessibili al titolare. Il riepilogo standard include alias, conteggi e ID. Attivando la descrizione condividi con Telegram il testo e le immagini dei ticket, che possono contenere dati riservati. Attivando titoli o link condividi con Telegram il testo dei titoli o gli URL interni di Azure con il nome dell’organizzazione.
- Lascia disattivata la registrazione degli URL in uscita. L’[API Telegram](https://core.telegram.org/bots/api#making-requests) include il token del bot nel percorso. Se il bot tace, controlla **Trigger Events → View events** e il codice di abbinamento.
- Una lettura fallita mantiene l’ultimo risultato valido della query. Se Telegram rifiuta esplicitamente un invio, il Worker riprova al controllo Azure successivo anche per i ticket nel frattempo usciti. Il riepilogo mostra ogni ID una volta per query. Se l’esito è incerto o il salvataggio finale fallisce, controlla `/status`. Per evitare duplicati il Worker non ripete automaticamente quell’invio, quindi potresti perdere un messaggio.
- D1 salva in una riga l’ID della chat, gli elenchi degli ID per query, gli ID in attesa e lo stato. I testi e le immagini dei ticket non vengono salvati. Usa query leggere per rispettare il [limite di 2 MB per riga](https://developers.cloudflare.com/d1/platform/limits/) e il [tempo di CPU del piano gratuito](https://developers.cloudflare.com/workers/platform/limits/). Per elenchi lunghi il messaggio mostra i conteggi e abbrevia la lista degli ID.

## Aggiornamento da KV

Sospendi il vecchio trigger. Nello **stesso Worker** mantieni il collegamento al namespace KV originale come `STATE`, aggiungi un database D1 vuoto come `DB` e pubblica il codice aggiornato. Inserisci un solo trigger `* * * * *`. Alla prima inizializzazione il Worker importa `telegram-chat` e `snapshots` da KV. Prima di rimuovere il collegamento `STATE`, verifica la migrazione con `/status` nella chat esistente.

## Test locali

Esegui `node --test` con Node.js 22.13 o successivo. I test usano SQLite integrato e servizi simulati, senza installare pacchetti o fornire credenziali reali. GitHub Actions esegue solo i test. Il monitoraggio inizia dopo la pubblicazione su Cloudflare e l’abbinamento della chat.

Dopo una modifica a `worker.mjs`, esegui `node scripts/sync-guide.mjs` per aggiornare la copia incorporata in `Avvio.html` e `Setup.html`, poi ripeti i test.
