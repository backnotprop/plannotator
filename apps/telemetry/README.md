# Plannotator daily ping

A Cloudflare Worker in front of three D1 tables of daily totals. Once a UTC day, each Plannotator tool a computer uses sends `POST /ping` with `{"version":"X.Y.Z","age_week":N,"tool":"plan","first":0|1,"favicon":"glass"}`. The Worker adds 1 to that day's total for that version, age bucket and tool, and, when `first` is 1 (the computer's first ping of the day), to the day's user total and to the day's count for that favicon. Releases before the `favicon` field send the same body without it; the Worker accepts that body for ever and counts no favicon for it. The client is `packages/shared/daily-ping.ts`.

## What it stores

`migrations/0001_daily.sql`:

- `daily(day, version, age_week, tool, n)`: one row per UTC day, version, age bucket and tool, and `n`, how many computers used that tool that day.
- `daily_total(day, version, age_week, n)`: one row per UTC day, version and age bucket, and `n`, how many computers used Plannotator at all that day.

`migrations/0002_daily_favicon.sql`:

- `daily_favicon(day, favicon, n)`: one row per UTC day and favicon, and `n`, how many computers had that favicon set that day (counted on the `first: 1` ping only). It is kept on its own, never next to the version, age bucket or tool.

Nothing else: no IP address, no header, no `request.cf` field (country, city, network), no time finer than the day, no row per request, and no ID. The Worker never reads a request header and never logs. `wrangler.toml` turns off Workers Logs, observability and Logpush, and serves only the custom domain (`workers_dev = false`, `preview_urls = false`). Never run `wrangler tail` against production.

`age_week` is the Fedora countme bucket: 1 the computer's first week, 2 weeks 2 to 4, 3 weeks 5 to 24, 4 older. `tool` is one of `inbox`, `plan`, `review`, `annotate`, `last`. `favicon` is the favicon set in Settings (config.json `favicon`): `glass`, `yellow`, `face` (the `totman` setting), or `none` when it was never picked (or holds anything else).

## Routes

- `POST /ping`: a body over 160 bytes gets `413`, by its Content-Length before any byte is read, or once the read passes 160 bytes; a body that is not exactly those four keys (`version` X.Y.Z, `age_week` 1-4, `tool` one of the five, `first` 0 or 1), or those four and `favicon` (one of `glass`, `yellow`, `face`, `none`), gets `400`; otherwise the upserts and `204`.
- `GET /totals`: `{"days":[{"day","users","age_week":{"1":..},"versions":{"0.28.46":..},"tools":{"plan":..},"favicon":{"glass":..}}]}` for the last 90 days, public (`access-control-allow-origin: *`). Served from the Cache API (`caches.default`) for 5 minutes, so repeated GETs do not read D1. `users`, `age_week` and `versions` count computers (from `daily_total`); `tools` counts computers per tool (from `daily`); `favicon` counts computers per favicon (from `daily_favicon`), only from releases that send it, so it adds up to less than `users` while older releases still ping.
- Anything else: `404`; a wrong method: `405`.

## Usage reports (`POST /usage`)

Once a UTC day, a Plannotator that has usage metrics on sends one report per tool group (`inbox`, `plan`, `annotate`, `review`) about a past day, at a random moment 5 to 55 minutes after its daily ping (never with it): which Inbox switches were on, which agent kinds wrote, how many threads, drafts, questions and so on (as buckets: `0`, `1`, `2-5`, `6-20`, `21+`), and which annotation-toolbar actions were used in plan review, annotate and code review. The Worker also accepts a report carrying several groups (the contract allows it); today's client sends one group per report. The contract (every fact, its allowed values, and the validator) is `packages/core/usage-metrics.ts`; a full example is `usage-report.sample.json`. The words for people and the switches are in `docs/agent-guides/server-and-storage.md` ("Usage metrics").

`migrations/0003_daily_usage.sql`:

- `daily_usage(day, fact, value, n)`: one row per UTC day, fact and value, and `n`, how many reports for that day said that value. A report adds 1 to one row per fact whose value is not `0`. A `0` writes nothing.
- `daily_usage_reports(day, grp, n)`: one row per UTC day and group (`inbox`, `plan`, `annotate`, `review`), and `n`, how many reports carried that group. The `0` count of a fact is this minus the fact's other values.

What the tables hold, and what they do not:

- There is no row per report, no ID, no version, no install age, no time and no row id (`WITHOUT ROWID`). Every row is a shared counter that many reports add to.
- No row holds two facts. A report's writes are one D1 batch of independent `n = n + 1` statements.
- Which groups came from the same computer is not kept: each group is its own report and adds to its own counter.
- `age_week` and `version` are deliberately not stored next to the facts. With few users, a rare bucket (one install in its first week on a given day) would make every row in that bucket that day belong to one install, and the bucket would rejoin its facts. The ping's tables already answer "how old, which version".

What the tables do not rule out, said plainly: D1 keeps a point-in-time restore history ("Time Travel", up to 30 days on the paid plan). Each report is written as one batch at one moment, so someone with account access who restored the database to the moments around one write could see which counters that batch moved, that is, one report's answers. The client narrows what that could tie together: each group is a separate report, and reports go 5 to 55 minutes after the ping (at a random moment), never in the same moment as the `/ping` rows that hold the version and install age. We do not use the restore history to look at individual reports. The privacy page says this in short ("The database provider keeps short-term backups for restoring the database; we don't use them to look at individual reports").

What the Worker does see: one request holds one group's facts of one computer for one day, in memory, for the length of the request. It never logs the body or an error (no `console`), never reads a header except `Content-Length` and, on `/usage`, `Content-Type`, never reads `request.cf`, and keeps nothing once the batch is written. What Cloudflare itself keeps with this `wrangler.toml` (logs, observability, Logpush and tail consumers off; `workers_dev` and preview URLs off): aggregate request analytics for the zone and the Worker (counts by status, path, country and the like, with no body), and IP addresses only in firewall events if a security rule ever acts on a request. No request body is stored by Cloudflare in this setup. Never run `wrangler tail` against production: a live tail streams each request's metadata, IP included, while it runs. (From the Cloudflare docs as we know them; check the dashboard's Analytics and Security pages after deploying.)

`GET /usage-totals`: `{"days":[{"day","groups":{"inbox":{"reports":42,"facts":{"caps.board":{"0":30,"1":12},…}},"plan":{"reports":"<5"}}}]}` for the last 90 days, public, cached 5 minutes under its own key. The rules (`sumUsageDays`, `suppressFact` in `src/handler.ts`; tested in `test/usage.test.ts`):

- **Closed days only.** A day is published only once no report can still arrive for it: reports are accepted for days 1 to 7 days back (`USAGE_MAX_DAYS_BACK`), so the newest published day is today minus 8 (UTC), `usageNewestClosedDay` in the contract, computed from the same constant. A day still open could be read before and after one report, and the difference would be that report.
- **A group with fewer than 5 reports** on a day shows only `"reports":"<5"`.
- **A fact with any count from 1 to 4 is hidden whole** (`"hidden"`), its `0` count included (the `0` count is the group's reports minus the fact's other values). Hiding only the small cells is not enough: a fact's cells add up to the published report count, so subtraction gives back the hidden sum, and hiding one more cell can still pin a small one (a hidden sum of 6 split into a small cell and a cell of at least 5 is 1 + 5). With whole facts hidden, every published number is 0, a report count of at least 5, or a cell of at least 5, and the shown cells of a fact add up to its report count, so subtracting published numbers never gives back a cell's count from 1 to 4 (a hidden fact gives back only the sum of all its cells, which is the report count).

`GET /totals` is unchanged.

### To deploy (the owner or the ops orchestrator runs these; never CI)

Safe before any release sends: the migration only adds two tables, and the Worker only adds two routes (`/ping` and `/totals` answer exactly as before; their tests are unchanged). Order matters: migration first, then the Worker (a Worker that writes to tables that do not exist yet would answer `/usage` with an error). Deploy before the release that sends. A release that sends to a Worker that is not deployed yet, or is down, loses nothing: the client gets a 404 or an error, says nothing, and tries again the next day for up to 7 days.

Run these in order, from `apps/telemetry`:

1. Before: note today's ping totals, to compare after.
   ```sh
   curl -s https://ping.plannotator.ai/totals | head -c 300
   ```
   Expected: `{"days":[{"day":"…","users":…` (the live totals).

2. See the pending migration.
   ```sh
   bunx wrangler d1 migrations list plannotator-ping --remote
   ```
   Expected: a table listing `0003_daily_usage.sql` as the one migration to apply (0001 and 0002 are already applied). If it says there are no migrations to apply, 0003 is already in: skip to step 4.

3. Apply it.
   ```sh
   bunx wrangler d1 migrations apply plannotator-ping --remote
   ```
   Expected: a prompt to confirm, then `0003_daily_usage.sql` with status ✅. Like 0001 and 0002, 0003 uses plain `CREATE TABLE` (the repo's convention): wrangler records each applied migration in `d1_migrations` and never applies one twice, so running this again only says there is nothing to apply. If it fails halfway, D1 rolls the migration back and it stays pending; run it again.

4. Confirm the tables exist (read-only).
   ```sh
   bunx wrangler d1 execute plannotator-ping --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
   ```
   Expected rows: `d1_migrations`, `daily`, `daily_favicon`, `daily_total`, `daily_usage`, `daily_usage_reports` (plus `_cf_KV` if D1 shows it).

5. Deploy the Worker.
   ```sh
   bunx wrangler deploy
   ```
   Expected: `Uploaded plannotator-ping`, `Deployed plannotator-ping triggers`, `ping.plannotator.ai (custom domain)`.

6. Check, after deploying. Each invalid body is refused before any write, so these add nothing to the totals. (`GET /totals` is answered from a 5-minute cache that may have been filled before the deploy, so it alone proves nothing: the POSTs below reach the new Worker directly.)
   ```sh
   # The ping still works: an invalid ping body is refused by the ping route.
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://ping.plannotator.ai/ping
   # The new route is live and strict.
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://ping.plannotator.ai/usage
   # A page's no-preflight post (text/plain) is refused unread.
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: text/plain' -d '{}' https://ping.plannotator.ai/usage
   # Nothing is published yet: a day appears only 8 days after it ends.
   curl -s https://ping.plannotator.ai/usage-totals
   ```
   Expected, line by line: `400`, `400`, `415`, `{"days":[]}`. A `404` on the second or third line means the old Worker is still serving: wait a minute and run them again.

7. After the cache window (5 minutes after step 6), check the ping totals again.
   ```sh
   curl -s https://ping.plannotator.ai/totals | head -c 300
   ```
   Expected: the same shape as in step 1, with today's `users` the same or higher.

Rollback, if any check fails:
```sh
bunx wrangler deployments list        # recent versions, newest first; note the one before this deploy
bunx wrangler rollback                # asks to confirm, then serves the previous version (or: bunx wrangler rollback <version-id>)
```
Expected: `Successfully rolled back` and the previous version id; then step 6's first line still prints `400` and the second and third print `404` (the old Worker has no `/usage`). The two new tables can stay (nothing else reads them; no migration needs undoing). Clients that already send get the `404`, say nothing, and keep their counts for up to 7 days.

Cost: a report writes one row for its group plus one per non-zero fact (an Inbox report at most 85 rows, a tool report at most 9; about 20 to 60 rows a computer on a busy day). At 1,000 computers a day that is about 60,000 row writes a day, within the Workers Paid plan's included D1 writes.

## Abuse

The Worker keeps no per-isolate rate limit, for `/ping` or `/usage`: isolates are many and short-lived, so a counter in one would bound nothing. What bounds `/usage` without one:

- Only `Content-Type: application/json` is read (else `415`, before the body). A web page cannot make a visitor's browser post that without a CORS preflight, and the Worker answers a preflight (`OPTIONS`) with `405` and no `Access-Control-Allow-*` header, so the browser never sends it.
- A body over 8 KB is refused unread (`413`, by its Content-Length or once the read passes 8 KB).
- One report per request: one D1 batch of one row per group it carries plus one per non-zero fact (at most 110 rows, 4 + 106, for a report carrying every group).
- Only the listed facts and values, only days 1 to 7 back: a forged report can only add 1 to counters that already exist for real days; it cannot add a new key, a larger number, or text.
- What is published hides small counts and open days (above), so forged reports cannot be used to reveal anyone's report.

If counts are ever inflated on purpose, add a Cloudflare rate-limiting rule for `/ping` and `/usage` at the zone; it stores nothing in this app.

## Deploy (owner only, never from CI)

```sh
cd apps/telemetry
bunx wrangler d1 create plannotator-ping        # put the printed id in wrangler.toml database_id
bunx wrangler d1 migrations apply plannotator-ping --remote
bunx wrangler deploy                            # serves ping.plannotator.ai only
```

A new migration (such as `0002_daily_favicon.sql`) is applied with the same `migrations apply` before the `deploy`. A change to the body ships Worker first: the deployed Worker must accept a body before any released client sends it.

The tests (`test/`) run in the root `bun test` against a fake D1.
