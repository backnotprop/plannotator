# Plannotator Inbox relay

A Cloudflare Worker with one Durable Object per mailbox. It carries pushes, and a paired phone's reads and answers, between a person's Inbox and their phones, and holds only what it cannot read: hashes, each phone's relay switch, its one push token (APNs or FCM), and envelopes sealed under keys made at pairing on the computer and the phone. The wire contract is `adr/implementation/inbox-mobile.md`, section 4, with section 10 for Android (FCM).

## Push

A device holds at most one push token: `PUT .../devices/:dev/apns` (iPhone) or `PUT .../devices/:dev/fcm` (Android), each clearing the other. `POST .../push` sends to whichever the device holds:

- APNs (`src/apns.ts`): HTTP/2 over a `connect()` TLS socket (`src/apns-h2.ts`), an ES256 provider token signed with the APNs key.
- FCM (`src/fcm.ts`): HTTP v1 `POST https://fcm.googleapis.com/v1/projects/<project>/messages:send` with plain `fetch`, the body `{ "message": { "token", "data": { "e": "<envelope>" }, "android": { "priority": "high", "collapse_key": "<collapse_id>" } } }`. The OAuth access token is minted from the service account: a JWT signed RS256 with WebCrypto, exchanged at `oauth2.googleapis.com/token`, reused for 50 minutes. FCM's `UNREGISTERED` deletes the token (`fcm_gone`), as Apple's 410 does (`apns_gone`).

With neither token a push answers `no_push_token`. Pushes are not rate limited: a push needs the phone's push token, which only the app and the relay hold.

## Relay 1.1

Contract section 4, "Relay 1.1 and push 2". The Inbox socket's `hello` says `version: "1.1"`; every 1.0 route answers as before.

- A phone's own socket, `GET .../devices/:dev/socket` (device bearer, hibernating): the relay sends `{ n }` when an item is stored for that device, nothing else, and ignores what the phone sends. Sockets are told apart by their tags (`inbox`; `device` and `device:<id>`), which survive hibernation.
- Cancel, `DELETE .../devices/:dev/commands/:id`: `204` while no Inbox socket has had the command, `409 already_handed` after, `404 command_not_found` when none is held. `commands.handed` defaults to handed: only 1.1's own insert writes 0, so a row 1.0 wrote (before the upgrade or during a rollback) is never taken back.
- The APNs topic per phone: `PUT .../apns` takes `topic`, checked against `APNS_TOPICS` (`[vars]` in `wrangler.toml`); no topic is `ai.plannotator.app`, as in 1.0. `hello` lists `topic` per device and the Inbox's socket gets `{ type: "topic" }` when it changes: the Inbox sends the kinds push 2 added only to such a phone. Apple's 410 deletes only the token it refused.
- A Live Activity: `PUT .../devices/:dev/liveactivity { token }` and `POST .../push { kind: "live", live }`, counts only (`src/live.ts`), at `<topic>.push-type.liveactivity`, priority 5.

The overrides `APNS_ORIGIN`, `FCM_ORIGIN` and `FCM_OAUTH_ORIGIN` exist only for the proof and are honored only when they name a loopback host (`127.0.0.1`, `localhost`, `[::1]`); any other value is ignored, logged once, and the production host is used.

## Cloud agents

A paired cloud agent (contract section 13, "Through the relay") is a device registered with `kind: "agent"`: carriage off for good (`carriage`, `apns`, `fcm` and pushes answer `403 agent_device`), and only results are kept for it, never a record item. It posts sealed commands and reads its own results like a phone, and acknowledges one result at a time (`ack { item }`). Its signal, `GET /v1/mailboxes/:mbx/signals/<token>`, needs no login and answers only `{ signal }`, a random value the Inbox changes (`POST .../devices/:dev/signal`) when the person writes in one of that agent's threads; it is limited to 20 reads a minute per signal (`src/limits.ts`). Removing the device deletes its signal with everything else it held. Cloud agents need no Worker secret: a relay deployed without the Apple and Google keys carries them.

## Accounts and sign-ins

The sign-in service tells the relay when an account is deleted or a sign-in ends, under the contract the service builds to (`src/accounts/` and `src/account.ts`):

- `DELETE /v1/accounts/<user>` with scope `account:delete`: the account was deleted.
- `DELETE /v1/accounts/<user>/sign-ins/<sid>` with scope `device:remove`: a sign-out, or a computer removed.

Each takes `Authorization: Bearer <service token>` and no body. The answer is `204` when done, when there was nothing to remove, and on every repeat, in any order. A bad, missing or expired token, or one from another issuer or for another audience, is `401`. A good token for another user or another route is `403`. `503` means try again: the keys could not be read, `SIGN_IN_ORIGIN` is not set, or the removal could not be saved. Any other path or method under `/v1/accounts` is `404`.

The token is a JWT signed `EdDSA` (Ed25519). The relay checks the signature with the service's public keys, then `iss`, `aud`, `exp`, `iat`, `nbf` if present, the token's life (5 minutes at most), `sub` against the path and `scope` against the route. It allows 60 seconds of clock difference. It does not remember `jti`: a repeat can only do again what was done. A person's token (audience `plannotator-relay`, 15 minutes) is checked the same way (`verifyPersonToken`), but no route takes one yet.

- `SIGN_IN_ORIGIN` (`[vars]` in `wrangler.toml`, not a secret): the service's origin, exactly, `https` and no trailing slash. It is the `iss` the relay accepts, and the keys are read from `<SIGN_IN_ORIGIN>/.well-known/jwks.json`. Not an https origin: both routes answer `503`.
- The keys are kept in the Worker's memory. A `kid` the relay does not hold, or keys older than 10 minutes, make it read the JWKS again, at most once a minute in each Worker instance. A read follows no redirect and stops after 5 seconds or 64 KiB. If a read fails, the keys already held still work for up to an hour after the last good read. Only Ed25519 public keys are taken.
- What it stores: one `Account` Durable Object per user id, which holds that the account was removed (kept 30 days) and which sign-in ids were removed (each kept 1 hour). Nothing else: no token, no name, no address. An alarm deletes each row when its time ends, and the object's storage when none is left. Nothing is logged but the route, the status and which check refused.
- Today the relay holds nothing tied to a user or a sign-in: the Inbox makes a mailbox with no account and registers its phones itself. So a removal is only that record. The record is for refusing a person's token from a removed account or sign-in, once a route takes those tokens.
- These routes have no rate limit, like pushes. A request without a valid signature is refused in the Worker and wakes no object. The only thing a stranger can cause is a JWKS read, and that happens at most once a minute.

## What the relay sees, and its limits

- It sees ids, hashes of the bearers, each device's relay switch and push token, sizes and timing. Everything else is sealed under keys it never holds.
- Anything held, a down item, a result or a command, is deleted once it is 30 days old: an alarm on the mailbox, set for its oldest row (`src/limits.ts`; `HELD_MAX_AGE_SECONDS` may only shorten it, for the proof).
- A device may hold at most 50 commands or 64 MiB of them; past that a command answers `429 too_many_held`.
- The Worker refuses a request before it wakes a mailbox when its route is unknown, it has no bearer where one is needed, or its body is too large by `Content-Length` (64 KiB, or 32 MiB and a little for a command).
- On a device route, a device the mailbox does not hold answers `401` like a wrong secret, so nobody can probe which devices exist.
- Mailbox creation is braked at 20 a minute per client address (`CF-Connecting-IP`; an IPv6 address counts by its /64, so one host cannot rotate through its block), in two steps: Cloudflare's rate limiting binding first, a cheap filter whose counts are approximate and cached per machine (requests on separate connections pass it well over 20), then that address's `CreateBrake` Durable Object (`src/create-brake.ts`), one count in a fixed 60 s window wherever the request lands. Over either: `429 too_many_requests` with `Retry-After`. The object keeps one row (the window's start and count, never the address) and deletes it when the window ends.
- The Worker answers a plain-http request with a bare `403` and no body, on every route (the zone's Always Use HTTPS redirect is a dashboard setting; this holds without it); only `wrangler dev` on loopback is served over http, and the proof runs it with `--upstream-protocol https` because it rewrites the URL to the custom domain.
- The creation brake fails closed off loopback: with no rate-limit binding, no `CreateBrake` binding, no `CF-Connecting-IP`, or either failing, creation answers `503 brake_unavailable`.
- A cloud agent's signal address is a secret inside a URL. Anything that logs URLs (Cloudflare request logs, Logpush, a proxy on the agent's side) keeps it, and whoever holds it learns that something changed in that agent's threads, and when; nothing more. Leave URL logging off, or redact `/signals/`.
- The signal's limit of 20 reads a minute is counted in the mailbox object's memory, so it starts again whenever Cloudflare unloads the object. It is a brake, not a quota.
- Not done: mailbox ids that prove themselves (`mbx_` plus random bytes plus a short HMAC under a Worker secret, checked by the Worker before it wakes an object). Today any well-formed id wakes an object, which stores nothing for an id never made. Adding it means a new Worker secret, a longer id the pairing string and `relay.json` must accept, and keeping today's ids working until their Inboxes make new mailboxes.

## Deploy

The owner deploys the relay, never CI. The steps for relay 1.1, with the checks to run after and how to roll back, are in `GOING-LIVE.md`. `wrangler.toml` names the custom-domain route `relay.plannotator.ai`; that route and the Worker go live only when the owner runs, from this folder:

```sh
wrangler secret put APNS_KEY              # the .p8 file's text
wrangler secret put APNS_KEY_ID
wrangler secret put APNS_TEAM_ID
wrangler secret put FCM_SERVICE_ACCOUNT   # the Firebase service account's JSON key file, whole
wrangler deploy
```

`FCM_SERVICE_ACCOUNT` is the key file Google's console downloads for a service account of the Firebase project (it names `project_id`, `client_email`, `private_key_id` and `private_key`); the account needs permission to send through the Firebase Cloud Messaging API. Pipe the file in (`wrangler secret put FCM_SERVICE_ACCOUNT < key.json`) and keep it out of the repository.

`wrangler deploy` also applies the Durable Object migrations in `wrangler.toml` (`v1` the mailboxes, `v2` the `CreateBrake` counts, `v3` the `Account` removals). To check the brake after a deploy, send 21 or more creates with an invalid body (`-d '{}'`), one `curl` per request so each opens its own connection: the first 20 answer `400`, the rest `429` until the minute ends.

After a deploy, `./live-check.sh` (not part of CI) checks the live relay: its plain answers, https only, a wrong token gets 401 or 404, and the creation brake answers 429; it makes no mailbox and leaves no data. Run it at most once a minute: it spends that minute's creations from your address.

No workflow deploys it, and no workflow holds a Cloudflare, Apple or Google secret. Without `APNS_KEY` the relay runs and every push to an APNs token answers `no_apns_key`; without `FCM_SERVICE_ACCOUNT` every push to an FCM token answers `no_fcm_key`.

## The proof

`test/accounts-routes.test.ts` proves the account and sign-in removals the same way, with a local stand-in for the sign-in service's JWKS and Ed25519 keys made for the run; `test/accounts-verify.test.ts` checks the tokens, keys and stored removals without wrangler. `test/relay-1-1.test.ts` proves relay 1.1 the same way, with this script as the Inbox and the phone; `test/sealed.test.ts` runs the Inbox's real relay client against it and searches every relay record, log line and push for a sentinel phrase. `bun test` from this folder runs the relay under `wrangler dev` (`test/wrangler-relay.ts`; `test/cloud-agent.test.ts` is the cloud agent's proof, with a stand-in routine holding only its pairing string) (local only, persisted under `.wrangler/proof-*`) against a compiled Inbox when `PLANNOTATOR_INBOX_TEST_BINARY` names one, the CLI from source otherwise. Apple is a local HTTP/2 server; Google's two hosts are local servers the relay reaches through `FCM_ORIGIN` and `FCM_OAUTH_ORIGIN` (proof-only variables), with a service account whose RSA key is made for the run. `RELAY_PROOF_APPLE=1` adds the check against Apple's real hosts; `INBOX_PROOF_DIR` keeps the carriage's transcript and storage dumps. The relay workflow (`.github/workflows/relay.yml`) runs exactly this. The root `bun test` skips this folder.
