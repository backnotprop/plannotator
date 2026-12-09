/**
 * The Plannotator Inbox relay: a Cloudflare Worker with one Durable Object
 * per mailbox (adr/implementation/inbox-mobile.md, sections 4 and 10). It carries
 * pushes, and the phone's reads and answers, between a person's
 * Inbox and their phones, and holds only what it cannot read: every body is
 * an envelope under a key made at pairing on the computer and the phone.
 *
 * The routes, each JSON, errors `{ error, code }`:
 *   POST   /v1/mailboxes                                the Inbox, at its first pairing (braked per IP: src/brake.ts)
 *   PUT    /v1/mailboxes/:mbx/devices/:dev              Inbox bearer: register a phone
 *   DELETE /v1/mailboxes/:mbx/devices/:dev              Inbox bearer: remove it
 *   PUT    /v1/mailboxes/:mbx/devices/:dev/carriage     device bearer: the phone's relay switch
 *   PUT    /v1/mailboxes/:mbx/devices/:dev/apns         device bearer: the phone's APNs token
 *   PUT    /v1/mailboxes/:mbx/devices/:dev/fcm          device bearer: the phone's FCM token (one push token per device)
 *   GET    /v1/mailboxes/:mbx/devices/:dev/items        device bearer: the held down items after a number
 *   POST   /v1/mailboxes/:mbx/devices/:dev/ack          device bearer: delete them, by number or store cursor
 *   POST   /v1/mailboxes/:mbx/devices/:dev/commands     device bearer: a command up, held for the Inbox
 *   POST   /v1/mailboxes/:mbx/push                      Inbox bearer: one push to one phone, through APNs or FCM
 *   GET    /v1/mailboxes/:mbx/socket                    Inbox bearer, WebSocket: hello, carriage, command; item, applied
 *
 * Relay 1.1 (`hello` says `version: "1.1"`; every 1.0 route answers as before):
 *   GET    /v1/mailboxes/:mbx/devices/:dev/socket          device bearer, WebSocket: `{ n }` when an item is stored for it
 *   DELETE /v1/mailboxes/:mbx/devices/:dev/commands/:id    device bearer: take back a command no Inbox socket has had
 *   PUT    /v1/mailboxes/:mbx/devices/:dev/liveactivity    device bearer: the Live Activity's push token
 *   PUT    .../apns takes `topic`; POST .../push takes `kind: "live"` (counts only)
 *
 * The sign-in service's removals (src/accounts/routes.ts), service token bearer, no body, 204 on repeats:
 *   DELETE /v1/accounts/:user                      the account was deleted
 *   DELETE /v1/accounts/:user/sign-ins/:sid        a sign-out, or a computer removed
 *
 * Account ties (src/accounts/person.ts, src/accounts/ties.ts), the person's token in `X-Plannotator-Account`:
 *   POST   /v1/mailboxes                            optional: the mailbox is made tied
 *   POST   /v1/mailboxes/:mbx/claim                 Inbox bearer and required: tie an existing mailbox (204, 409 another account)
 *   PUT    /v1/mailboxes/:mbx/devices/:dev          required when the mailbox is tied; ties the device
 * No other route reads the header.
 *
 * Owner-deployed (`wrangler deploy` from this folder, never from CI); lanes
 * run it under `wrangler dev` only.
 */
import { Account } from "./account";
import { ACCOUNT_HEADER, forwardHeaders, personDeps, presentedPerson } from "./accounts/person";
import { accountRoute, accountRouteDeps, isAccountPath } from "./accounts/routes";
import { braked } from "./brake";
import { CreateBrake } from "./create-brake";
import { plainHttp } from "./https-only";
import { DEVICE_ID, HASH, MAILBOX_ID, Mailbox, SIGNAL_TOKEN, WEBSOCKET_MESSAGE_LIMIT, json, refuse, type Env } from "./mailbox";

export { Account, CreateBrake, Mailbox };

/**
 * The `simple.period` of the `[[ratelimits]]` block, echoed as `Retry-After`.
 * Not exported: workerd refuses a named export from the entry module that is
 * not a handler or a class.
 */
const CREATE_PERIOD_SECONDS = 60;

const SMALL_BODY_MAX = 64 * 1024;
const COMMAND_BODY_MAX = WEBSOCKET_MESSAGE_LIMIT + 4096;

function routeOf(method: string, rest: string): { auth: boolean; max: number } | null {
  if (rest === "/socket") return method === "GET" ? { auth: true, max: 0 } : null;
  if (rest === "/push") return method === "POST" ? { auth: true, max: SMALL_BODY_MAX } : null;
  const signal = /^\/signals\/([^/]+)$/.exec(rest);
  if (signal) return method === "GET" && SIGNAL_TOKEN.test(signal[1]!) ? { auth: false, max: 0 } : null;
  const device = /^\/devices\/([^/]+)(?:\/([a-z]+)(?:\/([^/]+))?)?$/.exec(rest);
  if (!device || !DEVICE_ID.test(device[1]!)) return null;
  const sub = device[2];
  // `DELETE .../commands/:id` (1.1) is the only route with a third part.
  if (device[3] !== undefined) return sub === "commands" && method === "DELETE" ? { auth: true, max: SMALL_BODY_MAX } : null;
  const wanted: Record<string, string> = { "": "PUT DELETE", carriage: "PUT", apns: "PUT", fcm: "PUT", liveactivity: "PUT", items: "GET", socket: "GET", ack: "POST", commands: "POST", signal: "POST" };
  if (!(wanted[sub ?? ""] ?? "").split(" ").includes(method)) return null;
  return { auth: true, max: sub === "commands" ? COMMAND_BODY_MAX : SMALL_BODY_MAX };
}

async function cappedBody(req: Request, max: number): Promise<ArrayBuffer | null> {
  const length = Number(req.headers.get("content-length"));
  if (Number.isFinite(length) && length > max) return null;
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out.buffer;
}

function mailboxId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `mbx_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const insecure = plainHttp(req);
    if (insecure) return insecure;
    const url = new URL(req.url);
    if (isAccountPath(url.pathname)) return accountRoute(req, url.pathname, accountRouteDeps(env));
    if (url.pathname === "/v1/mailboxes") {
      if (req.method !== "POST") return refuse(404, "not_found");
      const brakes = env.CREATE_BRAKE;
      const counter = brakes && ((ip: string) => brakes.get(brakes.idFromName(ip)));
      const brake = await braked(req, env.MAILBOX_CREATE_LIMITER, counter, CREATE_PERIOD_SECONDS);
      if (brake) return brake;
      const raw = await cappedBody(req, SMALL_BODY_MAX);
      if (raw === null) return refuse(413, "body_too_large");
      let hash: unknown;
      try {
        hash = (JSON.parse(new TextDecoder().decode(raw)) as { secret_sha256?: unknown } | null)?.secret_sha256;
      } catch {
        hash = undefined;
      }
      if (typeof hash !== "string" || !HASH.test(hash)) return refuse(400, "bad_request", "secret_sha256: 64 lowercase hex.");
      // Optional: with a person's token the mailbox is made tied to that account, or not made.
      const presented = await presentedPerson(req, personDeps(env));
      if ("refusal" in presented) return refuse(presented.refusal.status, presented.refusal.code);
      // Made through an RPC on the object, never a fetchable path: a client cannot reach creation under an id it picks.
      const id = mailboxId();
      const stub = env.MAILBOX.get(env.MAILBOX.idFromName(id));
      const made = presented.person ? await stub.create(hash, presented.person, id) : await stub.create(hash);
      if (made === true) return json({ mailbox_id: id }, 201);
      if (made === false) return refuse(500, "internal_error", "The mailbox could not be made.");
      return refuse(made.status, made.code);
    }
    const match = /^\/v1\/mailboxes\/([^/]+)(\/.+)$/.exec(url.pathname);
    if (!match) return refuse(404, "not_found");
    if (!MAILBOX_ID.test(match[1]!)) return refuse(404, "mailbox_not_found");
    const stub = env.MAILBOX.get(env.MAILBOX.idFromName(match[1]!));
    if (match[2] === "/claim") {
      if (req.method !== "POST") return refuse(404, "not_found");
      const secret = /^Bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim())?.[1];
      if (!secret) return refuse(401, "unauthorized");
      if (!req.headers.has(ACCOUNT_HEADER)) return refuse(401, "account_required");
      const presented = await presentedPerson(req, personDeps(env));
      if ("refusal" in presented) return refuse(presented.refusal.status, presented.refusal.code);
      const claimed = await stub.claim(secret, presented.person!, match[1]!);
      return claimed.status === 204 ? new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } }) : refuse(claimed.status, claimed.code ?? "internal_error");
    }
    const route = routeOf(req.method, match[2]!);
    if (!route) return refuse(404, "not_found");
    if (route.auth && !/^Bearer\s+\S+$/i.test((req.headers.get("authorization") ?? "").trim())) return refuse(401, "unauthorized");
    // The person's token is read on a device's registration only; every other route ignores it and never reads the keys.
    let person = null;
    if (req.method === "PUT" && /^\/devices\/[^/]+$/.test(match[2]!)) {
      const presented = await presentedPerson(req, personDeps(env));
      if ("refusal" in presented) return refuse(presented.refusal.status, presented.refusal.code);
      person = presented.person;
    }
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await cappedBody(req, route.max);
    if (body === null) return refuse(413, "body_too_large");
    return stub.fetch(`https://mailbox${match[2]}${url.search}`, { method: req.method, headers: forwardHeaders(req, match[1]!, person), body });
  },
} satisfies ExportedHandler<Env>;
