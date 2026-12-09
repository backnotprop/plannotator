# Going live with relay 1.1 (owner steps)

Prepared, not run. Every step here needs the owner's Apple or Cloudflare account; no agent and no workflow runs them. Run them from `apps/relay/` in this repository.

What 1.1 adds is in `adr/implementation/inbox-mobile.md`, section 4, "Relay 1.1 and push 2". Everything it adds was proved under `wrangler dev` with a local stand-in for Apple (`test/relay-1-1.test.ts`, `test/sealed.test.ts`); nothing in it has reached Apple yet.

## 1. What you need first

- The APNs auth key: Apple Developer, Certificates, IDs & Profiles, Keys, a key with Apple Push Notifications service enabled. Apple lets you download its `.p8` file once.
- The key's Key ID (10 characters, shown with the key) and your Team ID (10 characters, Membership details).
- The app's bundle id, and any TestFlight or development build's bundle id that should get pushes.

## 2. The three secrets

Each command asks for the value, or reads it from the file you pipe in. Values are kept by Cloudflare as Worker secrets and never in a file in this repository.

| Secret | What it holds | Command |
|---|---|---|
| `APNS_KEY` | The `.p8` file's whole text, `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----` | `bunx wrangler secret put APNS_KEY < AuthKey_XXXXXXXXXX.p8` |
| `APNS_KEY_ID` | That key's Key ID | `bunx wrangler secret put APNS_KEY_ID` |
| `APNS_TEAM_ID` | Your Team ID | `bunx wrangler secret put APNS_TEAM_ID` |

Until all three are set, every push to an iPhone answers `no_apns_key` and nothing else changes. (`FCM_SERVICE_ACCOUNT`, for Android, is a later step; the README's Deploy section has it.)

## 3. The bundle ids

`wrangler.toml` holds `[vars] APNS_TOPICS = "ai.plannotator.app"`. To let another build get pushes, add its bundle id, comma-separated, for example `"ai.plannotator.app,ai.plannotator.app.dev"`, and commit the change. Keep `ai.plannotator.app` on the list while any app that names no topic is in use. A phone that registers a bundle id not on the list is refused (`400 topic_not_allowed`).

## 4. Deploy

```sh
bunx wrangler deploy
```

It adds one Durable Object class, `Account` (the sign-in service's removals, step 7), so migration `v3` runs. Each mailbox gains its new columns at its first request after the deploy. Open sockets close at the deploy, as at any deploy; the Inbox reconnects within a second, and phones poll until they open their socket again.

## 5. Check it

```sh
./live-check.sh
```

Expect every line to start with `ok`, including the three new ones:

```
ok    relay 1.1: GET devices/:dev/socket is served
ok    relay 1.1: DELETE devices/:dev/commands/probe is served
ok    relay 1.1: PUT devices/:dev/liveactivity is served
```

`FAIL  relay 1.0 still deployed: ...` means the deploy did not take. Run the script at most once a minute: it spends that minute's mailbox creations from your address.

Then one sealed push to your own paired test phone, on the computer whose Inbox it is paired with, after the app has registered its push token (the app's notifications allowed):

```sh
bun live-push-check.ts dev_XXXXXXXXXXXXXXXXXXXXXXXXXX
```

The device id is in Settings, Remote devices, or in `inbox/devices.jsonl`. The script reads this computer's mailbox and that phone's pairing secret, seals a test summary exactly as the Inbox seals a push, and prints only the relay's answer:

| Output | Meaning |
|---|---|
| `{"http":202,"sent":true,...}` | Apple took it. The phone shows "Plannotator relay check" |
| `"reason":"no_push_token"` | The app has not registered its token yet |
| `"reason":"no_apns_key"` | A secret is missing (step 2) |
| `"reason":"topic_not_allowed"` | The app's bundle id is not on `APNS_TOPICS` (step 3) |
| `"apns_status":403,"apns_reason":"InvalidProviderToken"` | The key, Key ID and Team ID do not belong together |
| `"apns_status":400,"apns_reason":"BadDeviceToken"` | The token's environment is wrong: a development build registers `sandbox`, TestFlight and the App Store `production` |
| `"apns_status":400,"apns_reason":"DeviceTokenNotForTopic"` or `"TopicDisallowed"` | The key's team or the bundle id does not match the build |

It never prints a secret, a key, an envelope or a token, and the test notification uses a thread id no real thread has, so it replaces no real notification.

## 6. Rolling back

This deploy carries a Durable Object migration (`v3`, the `Account` class). Cloudflare may refuse a rollback to a version from before that migration; this file does not promise that it works. Try it, and if Cloudflare refuses, use the switch-offs at the end of this step, which need no rollback.

```sh
bunx wrangler deployments list
bunx wrangler rollback <the version before 1.1>
```

What the person sees after a rollback to 1.0:

- The Inbox reads no version in `hello` and stops sending `live` pushes; question pushes and the phone's reads and answers go on unchanged.
- Phones lose their socket and poll `items`, as before. Cancel answers `404 not_found`, so a held write waits like any held write.
- A phone that registered a bundle id other than `ai.plannotator.app` gets no pushes, since 1.0 pushes every token under that id.
- The columns 1.1 added stay and 1.0 ignores them. A command 1.0 holds meanwhile is written without the `handed` mark, and the column defaults to handed, so when you deploy 1.1 again it cannot be taken back: Cancel answers `409` and its result says what happened. No write can be reported taken back after it ran.

To stop all iPhone pushes without a rollback: `bunx wrangler secret delete APNS_KEY`. Every push then answers `no_apns_key`.

To turn off everything that involves accounts without a rollback: set `SIGN_IN_ORIGIN = ""` under the top-level `[vars]` in `wrangler.toml` and run `bunx wrangler deploy`. Both removal routes then answer `503` (the sign-in service keeps trying), and a call that sends a person's token to tie answers `503`. Every call without that token works as before, and delivery to mailboxes and devices already tied keeps working. But pairing a device (phone or cloud agent) into a tied mailbox, or registering one there again, fails while the switch is on: `401 account_required` without a token, `503` with one. Untied mailboxes pair as before. Put the origin back and deploy to turn it on again.

## 7. The sign-in service's removals

The relay takes two calls from the sign-in service: `DELETE /v1/accounts/<user>` when an account is deleted, and `DELETE /v1/accounts/<user>/sign-ins/<sid>` when a person signs out or removes a computer (the README's "Accounts and sign-ins"). It checks each call's token with the service's public keys.

1. Check the address. `wrangler.toml` holds, under the top-level `[vars]`, `SIGN_IN_ORIGIN = "https://spaces.plannotator.ai"`: the real sign-in site's origin, exactly, with `https` and no trailing slash. The relay reads the keys from `https://spaces.plannotator.ai/.well-known/jwks.json`. Never write the test site's origin there: the production relay trusts only the real site. The test site is trusted only by the separate test copy ("The test copy", below), which has its own `SIGN_IN_ORIGIN` under `[env.staging.vars]`.
2. Deploy, as in step 4.
3. Check that it refuses. The made-up token is built in the shell when you run it (a header naming a key id the service never made, an empty payload, and a signature of zeros); no real token is used. Each `curl` must print the status shown, and it removes nothing:

```sh
RELAY=https://relay.plannotator.ai
MADE_UP="$(printf '%s' '{"alg":"EdDSA","kid":"made-up"}' | base64 | tr '+/' '-_' | tr -d '=\n').e30.$(printf '%086d' 0 | tr 0 A)"

# No token: 401
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE "$RELAY/v1/accounts/00000000-0000-0000-0000-000000000000"

# The made-up token, signed by no real key: 401
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE "$RELAY/v1/accounts/00000000-0000-0000-0000-000000000000" -H "Authorization: Bearer $MADE_UP"

# Plain http: 403 (or 301 to https, when the zone's Always Use HTTPS is on)
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE http://relay.plannotator.ai/v1/accounts/00000000-0000-0000-0000-000000000000
```

| Status | Meaning |
|---|---|
| `401` | The relay read the keys and refused the token. This is the right answer |
| `503` on the made-up token | The relay could not read the keys for it: `<SIGN_IN_ORIGIN>/.well-known/jwks.json` cannot be read, `SIGN_IN_ORIGIN` is not an https origin (step 1), or the relay read the keys less than a minute ago (it reads them at most once a minute, and answers `503`, try again, for a key id it could not look up). Wait a minute and run it once more |
| `404` | The deploy did not take |

The made-up token names a key id the service never made, so the relay reads the JWKS once to look for it. Run the check at most once a minute.

4. The sign-in service's first real call then answers `204`. Until this step is done, the service keeps retrying its removals, and an account deletion waits at the relay step.

## The test copy

A second, separate relay for trying the sign-in service's test site end to end without touching production. It is `[env.staging]` in `wrangler.toml`: a Worker named `plannotator-relay-staging` that shares nothing with production. It has its own name, so its own Durable Objects and storage; its own rate limit namespace; no custom domain, only its `workers.dev` address; and no secrets, so every push answers `no_apns_key` or `no_fcm_key`. It trusts only the test site, `https://d22ytx7q2y6lvr.cloudfront.net`. The production relay never trusts the test site.

Run these from `apps/relay/`, in this order.

1. Deploy the copy. Do not run `wrangler secret put` for it.

```sh
bunx wrangler deploy --env staging
```

Wrangler prints the copy's address near the end of its output, a line of the form `https://plannotator-relay-staging.<your-subdomain>.workers.dev`. The first deploy also runs the copy's own migrations (`v1` to `v3`) on the new Worker.

2. Check that the copy reads the test site's keys and refuses a made-up token. Put the address Wrangler printed in `RELAY`:

```sh
RELAY=https://plannotator-relay-staging.<your-subdomain>.workers.dev
MADE_UP="$(printf '%s' '{"alg":"EdDSA","kid":"made-up"}' | base64 | tr '+/' '-_' | tr -d '=\n').e30.$(printf '%086d' 0 | tr 0 A)"
curl -s -o /dev/null -w '%{http_code}\n' -X DELETE "$RELAY/v1/accounts/00000000-0000-0000-0000-000000000000" -H "Authorization: Bearer $MADE_UP"
```

It must print `401`. `503` means the copy could not read `https://d22ytx7q2y6lvr.cloudfront.net/.well-known/jwks.json`, or read it less than a minute ago: wait a minute and run it once more. `404` means the deploy did not take.

3. Give the address to the sign-in service's maintainer, so that the test site calls the copy instead of production, and point test builds of the Inbox and the app at it. Nothing in production changes.

To delete the test copy:

```sh
bunx wrangler delete --env staging
```

This removes the `plannotator-relay-staging` Worker and its address. Whether Cloudflare also deletes the copy's stored Durable Object data with it is not verified here; that data comes only from the test site and test builds.
