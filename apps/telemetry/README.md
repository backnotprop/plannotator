# Plannotator daily ping

A Cloudflare Worker in front of three D1 tables of daily totals. Once a UTC day, each Plannotator tool a computer uses sends `POST /ping` with `{"version":"X.Y.Z","age_week":N,"tool":"plan","first":0|1}`. The Worker adds 1 to that day's total for that version, age bucket and tool, and, when `first` is 1 (the computer's first ping of the day), to the day's user total. The releases that had a favicon picker send a fifth key, `favicon`; the Worker accepts that body for ever and counts it the same, but no longer records the favicon (there is one favicon now, so the stat was dropped). The client is `packages/shared/daily-ping.ts`.

## What it stores

`migrations/0001_daily.sql`:

- `daily(day, version, age_week, tool, n)`: one row per UTC day, version, age bucket and tool, and `n`, how many computers used that tool that day.
- `daily_total(day, version, age_week, n)`: one row per UTC day, version and age bucket, and `n`, how many computers used Plannotator at all that day.

`migrations/0002_daily_favicon.sql`:

- `daily_favicon(day, favicon, n)`: one row per UTC day and favicon, and `n`, how many computers had that favicon set that day (counted on the `first: 1` ping only), kept on its own, never next to the version, age bucket or tool. No longer written: the Worker stopped recording the favicon. The table and its rows stay (dropping it would be a migration on the production database, the owner's call).

Nothing else: no IP address, no header, no `request.cf` field (country, city, network), no time finer than the day, no row per request, and no ID. The Worker never reads a request header and never logs. `wrangler.toml` turns off Workers Logs, observability and Logpush, and serves only the custom domain (`workers_dev = false`, `preview_urls = false`). Never run `wrangler tail` against production.

`age_week` is the Fedora countme bucket: 1 the computer's first week, 2 weeks 2 to 4, 3 weeks 5 to 24, 4 older. `tool` is one of `inbox`, `plan`, `review`, `annotate`, `last`. `favicon`, sent only by older releases, is the favicon they had set in Settings: `glass`, `yellow`, `face` or `none`. It is validated and dropped.

## Routes

- `POST /ping`: a body over 160 bytes gets `413`, by its Content-Length before any byte is read, or once the read passes 160 bytes; a body that is not exactly those four keys (`version` X.Y.Z, `age_week` 1-4, `tool` one of the five, `first` 0 or 1), or those four and `favicon` (one of `glass`, `yellow`, `face`, `none`), gets `400`; otherwise the upserts and `204`.
- Anything else, `/totals` included: `404`; a wrong method: `405`.

Nothing reads the tables back over HTTP. The owner reads all totals with a read-only D1 query, as for the usage totals (below, "Reading the usage totals"), for example users per day:

```sh
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, SUM(n) AS users FROM daily_total GROUP BY day ORDER BY day"
```

## Usage reports (`POST /usage`)

Once a UTC day, a Plannotator that has usage metrics on sends one report per tool group (`inbox`, `plan`, `annotate`, `review`) about a past day, at a random moment 5 to 55 minutes after its daily ping (never with it): which Inbox switches were on, which agent kinds wrote, how many threads, drafts, questions and so on (as buckets: `0`, `1`, `2-5`, `6-20`, `21+`), and which annotation-toolbar actions were used in plan review, annotate and code review. The Worker also accepts a report carrying several groups (the contract allows it); today's client sends one group per report. The contract (every fact, its allowed values, and the validator) is `packages/core/usage-metrics.ts`; a full example is `usage-report.sample.json` (version 5; `test/fixtures/usage-report-v1.json` to `usage-report-v4.json` are a version-1 to version-4 report as releases before versions 2 to 5 send them). A report's `v` is its version (below, "Report versions"). The words for people and the switches are in `docs/agent-guides/server-and-storage.md` ("Usage metrics").

`migrations/0003_daily_usage.sql`:

- `daily_usage(day, fact, value, n)`: one row per UTC day, fact and value, and `n`, how many reports for that day said that value. A report adds 1 to one row per fact whose value is not `0`. A `0` writes nothing, except for a fact added after version 1 (below, "Report versions").
- `daily_usage_reports(day, grp, n)`: one row per UTC day and group (`inbox`, `plan`, `annotate`, `review`), and `n`, how many reports carried that group, of every version. The `0` count of a version-1 fact is this minus the fact's other values.

What the tables hold, and what they do not:

- There is no row per report, no ID, no version, no install age, no time and no row id (`WITHOUT ROWID`). Every row is a shared counter that many reports add to.
- No row holds two facts. A report's writes are one D1 batch of independent `n = n + 1` statements.
- Which groups came from the same computer is not kept: each group is its own report and adds to its own counter.
- `age_week` and `version` are deliberately not stored next to the facts. With few users, a rare bucket (one install in its first week on a given day) would make every row in that bucket that day belong to one install, and the bucket would rejoin its facts. The ping's tables already answer "how old, which version".

What the tables do not rule out, said plainly: D1 keeps a point-in-time restore history ("Time Travel", up to 30 days on the paid plan). Each report is written as one batch at one moment, so someone with account access who restored the database to the moments around one write could see which counters that batch moved, that is, one report's answers. The client narrows what that could tie together: each group is a separate report, and reports go 5 to 55 minutes after the ping (at a random moment), never in the same moment as the `/ping` rows that hold the version and install age. We do not use the restore history to look at individual reports. The privacy page says this in short ("The database provider keeps short-term backups for restoring the database; we don't use them to look at individual reports").

What the Worker does see: one request holds one group's facts of one computer for one day, in memory, for the length of the request. It never logs the body or an error (no `console`), never reads a header except `Content-Length` and, on `/usage`, `Content-Type`, never reads `request.cf`, and keeps nothing once the batch is written. What Cloudflare itself keeps with this `wrangler.toml` (logs, observability, Logpush and tail consumers off; `workers_dev` and preview URLs off): aggregate request analytics for the zone and the Worker (counts by status, path, country and the like, with no body), and IP addresses only in firewall events if a security rule ever acts on a request. No request body is stored by Cloudflare in this setup. Never run `wrangler tail` against production: a live tail streams each request's metadata, IP included, while it runs. (From the Cloudflare docs as we know them; check the dashboard's Analytics and Security pages after deploying.)

### Reading the usage totals

There is no public route for the usage totals: `GET /usage-totals` is an unknown path (`404`), and nothing else reads these two tables over HTTP. The owner reads them with a read-only D1 query, from `apps/telemetry`:

```sh
# Per day, how many reports gave each value of one fact (here: plan review's comment count).
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, value, n FROM daily_usage WHERE fact = 'plan.comment' ORDER BY day, value"
# Per day, how many reports carried each group.
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, grp, n FROM daily_usage_reports ORDER BY day, grp"
```

A version-1 fact's `0` count is not stored: it is that day's `daily_usage_reports.n` for the group minus the fact's other values. A fact added later (`inbox.caps.swarm`, `inbox.caps.coordinator`, `inbox.caps.thread_pane`, every `inbox.list.*` and `inbox.person.*`, and every version-4 fact, its `few` included) stores its `0` too, so its rows alone add up to the reports that carried it:

```sh
# Per day, how many Inbox reports had each experimental switch on (1) and off (0); older releases' reports are not in these rows.
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, fact, value, n FROM daily_usage WHERE fact IN ('inbox.caps.swarm', 'inbox.caps.coordinator', 'inbox.caps.thread_pane') ORDER BY day, fact, value"
```

### Report versions

A report's `v` is the version of the fact list it was built against. The Worker accepts every version a release has sent (`USAGE_SCHEMA_VERSIONS`), and each must be complete against its own list: a version-1 report with a version-2 fact, or a version-2 report missing one, gets `400`. A client says the oldest version that holds every fact of the groups it sends (`usageVersionFor`), so a group a new version did not touch is sent exactly as before.

- Version 1: the first list.
- Version 2: adds the Inbox switches `swarm`, `coordinator` and `thread_pane`, so every experimental switch is reported. Only the `inbox` group changed: plan, annotate and code review reports are still version 1.
- Version 3: adds the Inbox list's view (`inbox.list.view_smart`, `view_simple`, `view_agents`), a switch of view (`view_switched`), its orders (`sort_recent`, `sort_sent`), and the person's own use that day: whether they used the Inbox window (`inbox.person.used`), how many Sends they made (`inbox.person.sends`) and how many times they opened a thread (`inbox.person.threads_opened`). Again only the `inbox` group changed.
- Version 4: adds thirteen Inbox facts on how the person keeps up (`USAGE_KEEPING_UP_FACTS`; their rules and buckets: `docs/agent-guides/server-and-storage.md`, "Keeping up"): `inbox.threads.open`, `inbox.threads.waiting` and `inbox.threads.idle_7d` (buckets `0`, `1-5`, `6-20`, `21-100`, `101-500`, `501+`), `inbox.answer_time.{under_5m,under_1h,under_1d,longer}`, `inbox.answered_how.{recommended,other_choice,own_words}` and `inbox.questions.withdrawn` (the usual buckets), `inbox.messages.ask_nothing` (`few`, `0-25%`, `25-50%`, `50-75%`, `75-100%`) and `inbox.answer_hours` (`0`, `1-3`, `4-8`, `9-12`, `13+`). A version-4 fact holds only a value from its own list (another fact's bucket, a number or any other text is `400`). Its rows are keyed by the fact's text like every other: no migration. They are not published (below, "Why there is no public endpoint yet"). `test/fixtures/usage-report-v3.json` is a version-3 report as releases before version 4 send it (`usage-report-v2.json` the same for version 2).
- Version 5: adds five Inbox facts on whether people open a thread's earlier messages (`USAGE_EARLIER_FACTS`; rules: `docs/agent-guides/server-and-storage.md`, "Earlier messages"): `inbox.earlier.opens`, `row_opened`, `show_pressed` and `opens_looked_back` (the usual buckets) and `looked_back_share` (`few`, `0%`, `0-5%`, `5-15%`, `15-40%`, `40-100%`). `test/fixtures/usage-report-v4.json` is a version-4 report as releases before version 5 send it.

A fact added after version 1 writes its `0` row too. Releases from before it send the same group without that fact, so its `0` count cannot be worked out from `daily_usage_reports`. With the zero stored, the sum of the fact's rows is the number of reports that carried it. No new table and no migration: rows are keyed by the fact's text.

The order matters. A newer report is refused with `400` by a Worker that does not know its version (`parseUsageReport` returns null for an unknown `v` or an unknown key, and `/usage` answers `400` before any write). From the release that sends version 3, a client keeps a report answered `400` and tries it again at its next daily check, until the report is 7 days old (then it is dropped; any other refusal except `404`, `408` and `429` drops it at once). Releases before that drop a report answered `400`. From the release that sends version 4, a `400` first gets the same report once more at the version before (`fallback` in `packages/shared/usage-report.ts`): a Worker that knows only version 3 counts that one, so only the version-4 facts are missing for those days; if the fallback is answered `400` too, the report is kept and tried again the next day, as above. So deploy the Worker before the release that sends a new version. Only the `inbox` group is affected, because the other groups are still version 1. The Worker is safe to deploy at any time: it accepts every report released clients send today.

To add a fact: give it `since` (the new version) in `packages/core/usage-metrics.ts`, add the version to `USAGE_SCHEMA_VERSIONS`, keep a fixture of the previous version's report under `test/fixtures/`, and deploy the Worker (steps 0, 1, 3 to 5, then 10 and 11 below; no migration) before the release.

Why there is no public endpoint yet: anyone can send reports. A day takes reports for 7 days after it ends, so someone could send forged reports into a day that is still open, for example 5 reports for every value of every fact. Once the day is published, every count is then at least 5, so a rule that hides counts from 1 to 4 shows them all, and subtracting the forged 5 gives back the real counts. On a day with one real report, that is that person's whole report. Some facts are also tied to each other (the Inbox's count of agents started is `0` exactly when the count for each place it can start them is `0`), so published counts can be combined to give a small count. Until both are solved, the totals are not published.

### To deploy (the owner or the ops orchestrator runs these; never CI)

Safe before any release sends: the migration only adds two tables, and the Worker only adds one route, `POST /usage` (`/ping` answers exactly as before; its tests are unchanged). Order matters: migration first, then the Worker (a Worker that writes to tables that do not exist yet would answer `/usage` with an error). Deploy before the release that sends. A release that sends to a Worker that is not deployed yet, or is down, loses nothing: the client gets a 404 or an error, says nothing, and tries again the next day for up to 7 days.

Run every step in order. Run steps 0 and 1 from the repository root, and every later step from `apps/telemetry` (`cd apps/telemetry`). Every D1 command names the database, `plannotator-ping`.

**First, on this computer only (nothing touches Cloudflare):**

0. Install the pinned tools, so `bunx wrangler` is the wrangler in `bun.lock`, not another one.
   ```sh
   bun install --frozen-lockfile
   ```
   Expected: `Checked … installs` or `… packages installed`, and no lockfile change (`git status` shows `bun.lock` unchanged).

1. Confirm the Cloudflare account. `wrangler.toml` has no `account_id`, so wrangler uses the account you are signed in to.
   ```sh
   (cd apps/telemetry && bunx wrangler whoami)
   ```
   Expected: `You are logged in … associated with the email …`, then a table of accounts. It must show the account that owns `ping.plannotator.ai`. If it lists more than one account, set `CLOUDFLARE_ACCOUNT_ID=<that account's id>` in your shell for every later step. If it is the wrong login, run `bunx wrangler logout` and `bunx wrangler login`, and check again.

2. Make the local database (a file under `apps/telemetry/.wrangler/`, never production).
   ```sh
   bunx wrangler d1 migrations apply plannotator-ping --local
   ```
   Expected: `0001_daily.sql`, `0002_daily_favicon.sql` and `0003_daily_usage.sql` listed, each with status ✅ (or "No migrations to apply" when the local file already has them).

3. Run the Worker locally. Leave it running in its own terminal.
   ```sh
   bunx wrangler dev --local
   ```
   Expected: `Ready on http://localhost:8787` (or `http://127.0.0.1:8787`), with the binding `env.DB (plannotator-ping)` shown as local.

4. In a second terminal (also in `apps/telemetry`), send one valid report for yesterday. The sample's `day` is fixed, and the Worker only takes days 1 to 7 back, so give it yesterday's date first.
   ```sh
   YESTERDAY=$(date -u -v-1d +%F 2>/dev/null || date -u -d yesterday +%F)
   sed "s/\"day\": \"[0-9-]*\"/\"day\": \"$YESTERDAY\"/" usage-report.sample.json > /tmp/usage-report-dry-run.json
   curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' --data-binary @/tmp/usage-report-dry-run.json http://localhost:8787/usage
   ```
   Expected: `204`. A `400` means the day did not change or the sample no longer matches the contract: stop and fix that first.

5. Check that the report was counted in the local database.
   ```sh
   bunx wrangler d1 execute plannotator-ping --local --command "SELECT day, grp, n FROM daily_usage_reports ORDER BY day, grp"
   bunx wrangler d1 execute plannotator-ping --local --command "SELECT COUNT(*) AS rows_written FROM daily_usage"
   ```
   Expected: one row per group in the sample for yesterday, each with `n` 1 (2 if you sent it twice), and `rows_written` more than 0. Stop `wrangler dev` (Ctrl-C) after this.

**Then production:**

6. Before: note today's ping totals, to compare after.
   ```sh
   bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, SUM(n) AS users FROM daily_total GROUP BY day ORDER BY day DESC LIMIT 2"
   ```
   Expected: today's and yesterday's `users`.

7. See the pending migration.
   ```sh
   bunx wrangler d1 migrations list plannotator-ping --remote
   ```
   Expected: a table listing `0003_daily_usage.sql` as the one migration to apply (0001 and 0002 are already applied). If it says there are no migrations to apply, 0003 is already in: skip to step 9.

8. Apply it.
   ```sh
   bunx wrangler d1 migrations apply plannotator-ping --remote
   ```
   Expected: a prompt to confirm, then `0003_daily_usage.sql` with status ✅. Like 0001 and 0002, 0003 uses plain `CREATE TABLE` (the repo's convention): wrangler records each applied migration in `d1_migrations` and never applies one twice, so running this again only says there is nothing to apply. If it fails halfway, D1 rolls the migration back and it stays pending; run it again.

9. Confirm the tables exist (read-only).
   ```sh
   bunx wrangler d1 execute plannotator-ping --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
   ```
   Expected rows: `d1_migrations`, `daily`, `daily_favicon`, `daily_total`, `daily_usage`, `daily_usage_reports` (plus `_cf_KV` if D1 shows it).

10. Deploy the Worker.
    ```sh
    bunx wrangler deploy
    ```
    Expected: `Uploaded plannotator-ping`, `Deployed plannotator-ping triggers`, `ping.plannotator.ai (custom domain)`.

11. Check, after deploying. Each request below is refused before any write, so these add nothing to the totals.
    ```sh
    # The ping still works: an invalid ping body is refused by the ping route.
    curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://ping.plannotator.ai/ping
    # The new route is live and strict.
    curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://ping.plannotator.ai/usage
    # A page's no-preflight post (text/plain) is refused unread.
    curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: text/plain' -d '{}' https://ping.plannotator.ai/usage
    # The usage totals are not public.
    curl -s -o /dev/null -w '%{http_code}\n' https://ping.plannotator.ai/usage-totals
    # Neither are the ping totals.
    curl -s -o /dev/null -w '%{http_code}\n' https://ping.plannotator.ai/totals
    ```
    Expected, line by line: `400`, `400`, `415`, `404`, `404`. A `404` on the second or third line, or a `200` on the last, means the old Worker is still serving: wait a minute and run them again.

12. A few minutes later, run step 6's query again.
    Expected: today's `users` the same or higher.

Rollback, if any check fails (from `apps/telemetry`):
```sh
bunx wrangler deployments list        # recent versions, newest first; note the one before this deploy
bunx wrangler rollback                # asks to confirm, then serves the previous version (or: bunx wrangler rollback <version-id>)
```
Expected: `Successfully rolled back` and the previous version id; then step 11's first line still prints `400`, and the second and third print `404` (the old Worker has no `/usage`). The two new tables can stay (nothing else reads them; no migration needs undoing). Clients that already send get the `404`, say nothing, and keep their counts for up to 7 days.

Cost: a report writes one row for its group plus one per non-zero fact (an Inbox report at most 110 rows, a tool report at most 9; about 20 to 60 rows a computer on a busy day). At 1,000 computers a day that is about 60,000 row writes a day, within the Workers Paid plan's included D1 writes.

## Abuse

The Worker keeps no per-isolate rate limit, for `/ping` or `/usage`: isolates are many and short-lived, so a counter in one would bound nothing. What bounds `/usage` without one:

- Only `Content-Type: application/json` is read (else `415`, before the body). A web page cannot make a visitor's browser post that without a CORS preflight, and the Worker answers a preflight (`OPTIONS`) with `405` and no `Access-Control-Allow-*` header, so the browser never sends it.
- A body over 8 KB is refused unread (`413`, by its Content-Length or once the read passes 8 KB).
- One report per request: one D1 batch of one row per group it carries plus one per non-zero fact (at most 135 rows, 4 + 131, for a report carrying every group).
- Only the listed facts and values, only days 1 to 7 back: a forged report can only add 1 to counters that already exist for real days; it cannot add a new key, a larger number, or text.
- Nothing is published from these tables (above, "Reading the usage totals"), because forged reports could be used to reveal a real report from published totals.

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
