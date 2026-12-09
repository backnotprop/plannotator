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

Once a UTC day, a Plannotator that has usage metrics on sends one report per group (`inbox`, `ui`, `plan`, `annotate`, `review`) about a past day, at a random moment 5 to 55 minutes after its daily ping (never with it): which Inbox switches were on, which agent kinds wrote, how many threads, drafts, questions and so on (as buckets: `0`, `1`, `2-5`, `6-20`, `21+`), how the Inbox looks (each row option on or off, the text size and theme mode as fixed choices, which list views a window had chosen), what a window did (opened the Inbox, opened a thread, showed the phone layout, opened with the sidebar folded away), how many projects there are, how many messages agents wrote, how many of them show a picture from the computer, and how many such pictures they show; in the `ui` group, which of the Inbox's buttons and menu items a window used at least once (each a switch: never how often, never on which thread, project, agent or tag; sent only for a day a window reported something); and which annotation-toolbar actions were used in plan review, annotate and code review. The Worker also accepts a report carrying several groups (the contract allows it); today's client sends one group per report. The contract (every fact, its allowed values, and the validator) is `packages/core/usage-metrics.ts`; a full example is `usage-report.sample.json` (version 3; `test/fixtures/usage-report-v1.json` and `test/fixtures/usage-report-v2.json` are reports as releases before version 2 and version 3 send them). A report's `v` is its version (below, "Report versions"). The words for people and the switches are in `docs/agent-guides/server-and-storage.md` ("Usage metrics").

`migrations/0003_daily_usage.sql`:

- `daily_usage(day, fact, value, n)`: one row per UTC day, fact and value, and `n`, how many reports for that day said that value. A report adds 1 to one row per fact whose value is not `0`. A `0` writes nothing, except for a fact added after its group (below, "Report versions"). A choice (`inbox.look.text_size`, `inbox.look.theme`) is never `0`: its value is always written.
- `daily_usage_reports(day, grp, n)`: one row per UTC day and group (`inbox`, `ui`, `plan`, `annotate`, `review`), and `n`, how many reports carried that group, of every version. The `0` count of a fact that came with its group (every version-1 fact, every `ui` fact) is this minus the fact's other values.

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

A version-1 fact's `0` count is not stored: it is that day's `daily_usage_reports.n` for the group minus the fact's other values. The same holds for every `ui` fact (the group came with version 3, so every `ui` report carries every one of them): its rows are only `1`s, and its `0` is the day's `ui` reports minus them. A `ui` report is sent only for a day a window of the Inbox reported something (`inbox.window.opened` at least), so the `ui` reports are the days a window was open:

```sh
# Per day, how many ui reports (computers with a window open) and how many used each control at least once.
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT r.day, u.fact, u.n AS used, r.n AS reports FROM daily_usage u JOIN daily_usage_reports r ON r.day = u.day AND r.grp = 'ui' WHERE u.fact LIKE 'ui.%' ORDER BY r.day, u.n DESC"
```

A control in the fixed list with no row on a day was used by no one that day. A fact added later (version 2's `inbox.caps.swarm`, `inbox.caps.coordinator`, `inbox.caps.thread_pane`; every version-3 fact) stores its `0` too, so its rows alone add up to the reports that carried it:

```sh
# Per day, how many Inbox reports had each experimental switch on (1) and off (0); older releases' reports are not in these rows.
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, fact, value, n FROM daily_usage WHERE fact IN ('inbox.caps.swarm', 'inbox.caps.coordinator', 'inbox.caps.thread_pane') ORDER BY day, fact, value"
# Per day, how the Inbox looks (version 3): each row option on, the text size, the theme mode and which list views a window had chosen.
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, fact, value, n FROM daily_usage WHERE (fact LIKE 'inbox.rows.%' AND value = '1') OR fact LIKE 'inbox.look.%' OR (fact LIKE 'inbox.view.%' AND value = '1') ORDER BY day, fact, value"
# Per day, agents' messages and the pictures from the computer in their bodies; an image link to a web address is not counted (a share: with_picture over agent, from the same reports).
bunx wrangler d1 execute plannotator-ping --remote --command "SELECT day, fact, value, n FROM daily_usage WHERE fact IN ('inbox.messages.agent', 'inbox.messages.with_picture', 'inbox.artifacts.inline_images') ORDER BY day, fact, value"
```

Each fact is counted on its own, as everywhere here: the tables say how many reports had Compact rows on and how many had the dark theme, never how many had both. The look is read at report time (like the Inbox switches), not as it was through the day; the list views are which views a window had chosen that day, whether or not the list was on screen (the view is each browser's own). The pictures counted are those stored on the computer; an image link to a web address counts 0.

### Report versions

A report's `v` is the version of the fact list it was built against. The Worker accepts every version a release has sent (`USAGE_SCHEMA_VERSIONS`), and each must be complete against its own list: a version-1 report with a version-2 fact, or a version-2 report missing one, gets `400`. A client says the oldest version that holds every fact of the groups it sends (`usageVersionFor`), so a group a new version did not touch is sent exactly as before.

- Version 1: the first list.
- Version 2: adds the Inbox switches `swarm`, `coordinator` and `thread_pane`, so every experimental switch is reported. Only the `inbox` group changed: plan, annotate and code review reports are still version 1.
- Version 3: adds how the Inbox looks (`inbox.rows.<option>` for each of the 24 row options, `inbox.rows.custom`, `inbox.look.text_size`, `inbox.look.theme`, `inbox.look.sidebar_custom`, `inbox.view.grouped` / `list` / `agents`) and the pictures from the computer in agents' messages (`inbox.messages.agent`, `inbox.messages.with_picture`, `inbox.artifacts.inline_images`), and the choice kind (a fact whose value is one of its own few words); what a window did (`inbox.window.opened`, `inbox.window.thread_opened`, `inbox.window.phone`, `inbox.look.sidebar_collapsed`) and `inbox.projects.count`; and the new `ui` group, which of the Inbox's buttons and menu items a window used (`USAGE_USE_FACTS`, 109 switches). The plan, annotate and code review groups did not change.

A fact added after its group writes its `0` row too. Releases from before it send the same group without that fact, so its `0` count cannot be worked out from `daily_usage_reports`. With the zero stored, the sum of the fact's rows is the number of reports that carried it. A fact that came with its group (every version-1 fact; every `ui` fact, since the `ui` group came with version 3) does not: every report of its group carries it (`usageZeroStored`). No new table and no migration: rows are keyed by the fact's text, groups by theirs.

The order matters. A newer report is refused by a Worker that does not know its version, and a client drops a refused report (a `400` is not tried again, unlike a `404` or an error). So deploy the Worker before the release that sends a new version. If a release reaches users first, that release's Inbox reports are lost until the Worker is deployed: only the `inbox` and `ui` groups, because the other groups are still version 1. The Worker is safe to deploy at any time: it accepts every report released clients send today.

To add a fact: give it `since` (the new version) in `packages/core/usage-metrics.ts`, add the version to `USAGE_SCHEMA_VERSIONS`, keep a fixture of the previous version's report under `test/fixtures/`, and deploy the Worker (steps 0, 1, 3 to 5, then 10 and 11 below; no migration) before the release.

Why there is no public endpoint yet: anyone can send reports. A day takes reports for 7 days after it ends, so someone could send forged reports into a day that is still open, for example 5 reports for every value of every fact. Once the day is published, every count is then at least 5, so a rule that hides counts from 1 to 4 shows them all, and subtracting the forged 5 gives back the real counts. On a day with one real report, that is that person's whole report. Some facts are also tied to each other (the Inbox's count of agents started is `0` exactly when the count for each place it can start them is `0`), so published counts can be combined to give a small count. Until both are solved, the totals are not published.

`GET /totals` is unchanged.

### To deploy (the owner or the ops orchestrator runs these; never CI)

Version 3 means one list only once #4731 (how the Inbox looks) and #4764 (the `ui` group) are both merged, so deploy the Worker once, from main with both merged, and never from either alone.

Safe before any release sends: the migration only adds two tables, and the Worker only adds one route, `POST /usage` (`/ping` and `/totals` answer exactly as before; their tests are unchanged). Order matters: migration first, then the Worker (a Worker that writes to tables that do not exist yet would answer `/usage` with an error). Deploy before the release that sends. A release that sends to a Worker that is not deployed yet, or is down, loses nothing: the client gets a 404 or an error, says nothing, and tries again the next day for up to 7 days.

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
   curl -s https://ping.plannotator.ai/totals | head -c 300
   ```
   Expected: `{"days":[{"day":"…","users":…` (the live totals).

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

11. Check, after deploying. Each request below is refused before any write, so these add nothing to the totals. (`GET /totals` is answered from a 5-minute cache that may have been filled before the deploy, so it alone proves nothing: the POSTs below reach the new Worker directly.)
    ```sh
    # The ping still works: an invalid ping body is refused by the ping route.
    curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://ping.plannotator.ai/ping
    # The new route is live and strict.
    curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{}' https://ping.plannotator.ai/usage
    # A page's no-preflight post (text/plain) is refused unread.
    curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: text/plain' -d '{}' https://ping.plannotator.ai/usage
    # The usage totals are not public.
    curl -s -o /dev/null -w '%{http_code}\n' https://ping.plannotator.ai/usage-totals
    ```
    Expected, line by line: `400`, `400`, `415`, `404`. A `404` on the second or third line means the old Worker is still serving: wait a minute and run them again.

12. After the cache window (5 minutes after step 11), check the ping totals again.
    ```sh
    curl -s https://ping.plannotator.ai/totals | head -c 300
    ```
    Expected: the same shape as in step 6, with today's `users` the same or higher.

Rollback, if any check fails (from `apps/telemetry`):
```sh
bunx wrangler deployments list        # recent versions, newest first; note the one before this deploy
bunx wrangler rollback                # asks to confirm, then serves the previous version (or: bunx wrangler rollback <version-id>)
```
Expected: `Successfully rolled back` and the previous version id; then step 11's first line still prints `400`, and the second and third print `404` (the old Worker has no `/usage`). The two new tables can stay (nothing else reads them; no migration needs undoing). Clients that already send get the `404`, say nothing, and keep their counts for up to 7 days.

Cost: a report writes one row for its group plus one per non-zero fact and one per fact added after its group (an Inbox report at least 43 rows and at most 127; a `ui` report at least 1 and at most 110, one per control used that day, no row for one not used; a tool report at most 9; about 60 to 150 rows a computer on a busy day). At 1,000 computers a day that is about 150,000 row writes a day, within the Workers Paid plan's included D1 writes. Had the `ui` facts been in the `inbox` group with their zeros stored, every Inbox report would write 109 more rows, used or not.

## Abuse

The Worker keeps no per-isolate rate limit, for `/ping` or `/usage`: isolates are many and short-lived, so a counter in one would bound nothing. What bounds `/usage` without one:

- Only `Content-Type: application/json` is read (else `415`, before the body). A web page cannot make a visitor's browser post that without a CORS preflight, and the Worker answers a preflight (`OPTIONS`) with `405` and no `Access-Control-Allow-*` header, so the browser never sends it.
- A body over 8 KB is refused unread (`413`, by its Content-Length or once the read passes 8 KB).
- One report per request: one D1 batch of one row per group it carries plus one per non-zero fact (at most 262 rows, 5 + 257, for a report carrying every group; the longest such body is about 4.1 KB, half the cap).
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
