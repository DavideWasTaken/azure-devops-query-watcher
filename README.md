# Azure DevOps Query Watcher

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/DavideWasTaken/azure-devops-query-watcher)

[![Tests](https://github.com/DavideWasTaken/azure-devops-query-watcher/actions/workflows/test.yml/badge.svg)](https://github.com/DavideWasTaken/azure-devops-query-watcher/actions/workflows/test.yml)
[Italiano](README.it.md) · [MIT License](LICENSE) · [Download ZIP](https://github.com/DavideWasTaken/azure-devops-query-watcher/archive/refs/heads/main.zip)

Get one private Telegram digest when work items enter your saved Azure Boards queries. A Cloudflare Worker checks the queries every 30 minutes, even when your computer is off.

**Example** — Triage contains #101 and #102 at 09:00. At 09:30 it contains #102 and #103. The bot reports #103, even if the ticket was created last week. If #103 also enters Urgent, it appears under both aliases.

```text
🎫 New items

Triage (1)
#103

Urgent (2)
#103  #109
```

The first successful read of each query records the existing items without reporting them as new. Edits, reordering and exits alone produce no digest. A ticket that leaves and returns counts again if the watcher observed its absence. Changes entirely between polls are invisible.

The bot writes in **English** by default, or in **Italian** with [`BOT_LANGUAGE=it`](#optional-text-variables). The setup guide comes in both languages, [Setup.html](Setup.html) and [Avvio.html](Avvio.html).

## Quick start

**Already using D1?** Deploy just the updated [worker.mjs](worker.mjs) to your existing Worker. Keep the same database, secrets and trigger. If you use KV, [upgrade in place](#upgrade-from-kv). Versions without `BOT_LANGUAGE` always wrote in Italian: to keep it, set `BOT_LANGUAGE` to `it` before updating the code.

1. Create a bot with [@BotFather](https://t.me/BotFather) using `/newbot`. Leave webhooks off and keep other clients from polling this bot.
2. Create an [Azure DevOps PAT](https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?view=azure-devops) for one organization with **Work Items → Read**. Set an expiration date. Choose saved **Flat list of work items** queries accessible through the [query by ID API](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/wiql/query-by-id?view=azure-devops-rest-7.1).
3. Extract the ZIP and open **Setup.html** locally. In this offline guide, enter just your Azure DevOps organization name to add queries later via Telegram. For fixed queries, enter each alias and saved URL instead. Use **Copy QUERIES** and **Copy PAIR_CODE**. Keep the page open through pairing. Reloading generates a different code.
4. Click **Deploy to Cloudflare** above. The [deployment flow](https://developers.cloudflare.com/workers/platform/deploy-buttons/) creates a copy of the repository in your Git account and provisions a dedicated D1 database bound as `DB`. Enter the four secrets below and finish deployment. If a prompt is missing, add the value as a **Secret** under **Settings → Variables and Secrets**.
5. Immediately before or after deployment, use **Copy command** to send `/start <PAIR_CODE>` with your actual code in a **private chat with your bot**. Keep the code private. Send `/status` after the first scheduled run. Once the bot replies, remove the `PAIR_CODE` secret and save.

| Cloudflare secret | Value |
| --- | --- |
| `AZURE_PAT` | Read-only Azure DevOps token |
| `TELEGRAM_TOKEN` | BotFather token |
| `QUERIES` | Organization only, e.g. `{"organization":"contoso"}`, or a JSON array of fixed queries. The secret can hold up to 5 KB. |
| `PAIR_CODE` | Temporary random code of 32 lowercase hexadecimal characters |

[.dev.vars.example](.dev.vars.example) lists the secret names for setup. Enter token values only in [Cloudflare Secrets](https://developers.cloudflare.com/workers/configuration/secrets/). Keep them out of the guide, chat, source files, logs and GitHub issues.

**Manual setup** — Follow Setup.html in the [Cloudflare dashboard](https://dash.cloudflare.com/). Deploy [worker.mjs](worker.mjs), bind a dedicated D1 database as `DB`, add the secrets and set one [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) to `* * * * *`. Pair as in step 5. The Worker creates the `watcher` table automatically. Keep workers.dev, preview URLs and Workers Traces disabled.

## Commands and alerts

The Worker polls Telegram once a minute without a public HTTP endpoint. A new [Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) can take up to 15 minutes to activate. After pairing, only the linked private chat can issue commands. Expect a response within about a minute. Regular Azure checks run on the hour and on the half-hour.

| Command | Result |
| --- | --- |
| `/status` | See the last successful run, any uncertain deliveries and each failing query’s alias, attempt count and problem. |
| `/check` | Run an extra check and reply even if there are no new work items. |
| `/add` | Show instructions. Include an alias and a saved query URL to start monitoring it. |
| `/list` | List all aliases and show whether each comes from Cloudflare or Telegram, and whether descriptions are on. |
| `/desc on Urgent bugs` | For new items in that query, also send the full description with its images. `/desc off` goes back to the alert only. |
| `/remove Urgent bugs` | Stop monitoring a query added via chat. The saved Azure query stays intact. |

### Full descriptions and images

After `/add` the bot asks whether you also want descriptions and shows two buttons that send `/desc on` or `/desc off`. Until you turn them on you only get the alert. The command also works for existing and fixed queries.

- The description follows the digest. **The whole text is sent**. If it exceeds Telegram's limit it continues in the next messages. For bugs it also includes the repro steps.
- **Descriptions and images can be copied**, for example to paste them into Claude Code. Each text message is a single block, so you can copy it whole. Links inside it are plain text. Unlike the digest, these messages can also be forwarded and saved.
- **Attached images arrive in the order of the text**, up to 20 MB each. Images hosted outside your Azure DevOps organization appear as links, because the Worker only sends the PAT to your organization.
- When there is a lot of content, delivery continues over the following minutes to respect the [50 requests per invocation](https://developers.cloudflare.com/workers/platform/limits/) of the free plan. `/status` shows how many descriptions are left and `/desc off` cancels the queued ones for that query.
- An item present in several queries with descriptions is sent once. If a read fails three times you get a notice in place of the content.

### Optional text variables

| Variable | Effect |
| --- | --- |
| `BOT_LANGUAGE` | Language of the bot messages. English by default, `it` for Italian. |
| `SHOW_TITLES` | Set to `true` to include work item titles when available. Off by default. |
| `SHOW_LINKS` | Set to `true` to make IDs clickable in Telegram. Off by default. |
| `PAT_EXPIRES_ON` | Enter `YYYY-MM-DD` for one reminder on that UTC date. Update or remove it when rotating the token. Query failure alerts work independently of this setting. |

### When a monitored query fails

The Worker keeps the last valid result and retries only the affected query on the next two one-minute runs. That makes **three attempts in total**. A `Retry-After` header on HTTP 429 or 503 can delay the next attempt. Other queries continue on their usual schedule.

After **three consecutive failures**, the bot sends one Telegram alert for that query with its alias, the likely cause and the HTTP status code when available. It sends a recovery message on the first successful read after the alert. Use `/status` to check progress or `/check` to request a manual check.

| Response | What to check |
| --- | --- |
| 401 | Check authentication, including whether the PAT is valid and unexpired. |
| 403 | Check read permissions and organization policies. |
| 404 | Verify that the query still exists and the PAT owner can access it. |
| 203, redirect or unexpected HTML with a 2xx status | Check for a sign-in page or proxy. This response alone does not establish that the PAT expired. |
| Network error, 429 or 5xx | The problem may be temporary. This includes server errors that return HTML. Check connectivity, rate limits and service status. |

## Query configuration

**From Telegram** — In the paired private chat, send one line with an alias of 1–32 letters, digits, spaces, hyphens or underscores followed by a standard `dev.azure.com` URL. Telegram sees the URL, so strip any parameters before sending.

```text
/add Urgent bugs https://dev.azure.com/contoso/Backend/_queries/query/11111111-2222-4333-8444-555555555555
```

The bot makes **one validation request** for each new query added with `/add`. If it fails, check the URL, access and flat list format, then send the command again. On success, the bot saves the query and confirms the existing count without alerting on those items. D1 stores the organization, project, query GUID and alias across restarts.

The bot processes up to four `/add` or `/remove` commands per minute. Additional commands stay in the queue.

**Fixed queries** — Manage these only in the Cloudflare `QUERIES` secret. You can combine both sources within one organization, up to 40 queries total. If you add a fixed query with the same alias or ID as a query already registered via chat, the chat entry pauses and can resume when you resolve the conflict.

This example configures two fixed queries.

```json
[
  {"alias":"Triage","organization":"contoso","project":"Backend","id":"11111111-2222-4333-8444-555555555555"},
  {"alias":"Urgent","organization":"contoso","project":"Mobile","id":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}
]
```

Renaming a fixed alias preserves its history. Editing filters can bring existing items into the results. Removing the trigger pauses both polling and commands.

## Privacy and reliability

- Check your organization's policies before sending work data to Cloudflare and Telegram. The PAT can read other items available to its owner. By default, the digest contains aliases, counts and IDs. Enabling descriptions shares the text and images of your items with Telegram, which may include confidential data. Enabling titles or links shares ticket text or internal Azure URLs, including your organization name, with Telegram.
- Keep outbound URL tracing disabled. The [Telegram Bot API](https://core.telegram.org/bots/api#making-requests) includes the bot token in the URL path. If the bot is silent, check **Trigger Events → View events** and the pairing code.
- A failed Azure read preserves that query's previous results. If Telegram explicitly rejects a digest, the next Azure check retries those entries even if they have since left the query. Each ID appears once per query in the digest. If delivery is uncertain or the final database write fails, check `/status`. The watcher avoids automatic resends in that case, so a message can be missed. Exactly-once delivery is not guaranteed.
- D1 stores the chat ID, query snapshots, pending IDs and status in one row. Item text and images are not stored. Keep result sets small enough for the [2 MB D1 row limit](https://developers.cloudflare.com/d1/platform/limits/) and the [Workers Free CPU allowance](https://developers.cloudflare.com/workers/platform/limits/). Long digests show counts and truncate the ID list.

## Upgrade from KV

Pause the old trigger. In the **same Worker**, keep the original KV namespace bound as `STATE`, attach an empty D1 database as `DB` and deploy the updated code. Add a single `* * * * *` trigger. On first initialization the Worker imports `telegram-chat` and `snapshots` from KV. Confirm the migration with `/status` in your existing chat before removing the `STATE` binding.

## Local tests

Run `node --test` with Node.js 22.13 or later. Tests use built-in SQLite and simulated services. No installation or real credentials are required. GitHub Actions runs tests only. Monitoring starts after Cloudflare deployment and pairing.

After editing `worker.mjs`, run `node scripts/sync-guide.mjs` to refresh the copy embedded in `Setup.html` and `Avvio.html`, then rerun the tests.
