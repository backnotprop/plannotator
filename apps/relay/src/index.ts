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
 * Account ties (src/accounts/tie.ts), the Inbox's relay pass in `X-Plannotator-Account`:
 *   POST   /v1/mailboxes                optional pass: the mailbox is made tied to its account
 *   POST   /v1/mailboxes/:mbx/claim     Inbox bearer, then a pass: tie an existing mailbox (204; 409 another account)
 *   DELETE /v1/mailboxes/:mbx/claim     Inbox bearer: untie it (204, also when untied)
 * An account holds at most ACCOUNT_TIES_MAX (50) mailboxes: one more is 429 too_many_mailboxes.
 * No other route reads the header.
 *
 * Owner-deployed (`wrangler deploy` from this folder, never from CI); lanes
 * run it under `wrangler dev` only.
 */
import { Account } from "./account";
import { ACCOUNT_HEADER, passDeps, presentedPass, type TieRefusal } from "./accounts/tie";
import { braked } from "./brake";
import { CreateBrake } from "./create-brake";
import { plainHttp } from "./https-only";
import { DEVICE_ID, HASH, Mailbox, SIGNAL_TOKEN, WEBSOCKET_MESSAGE_LIMIT, json, refuse, type Env } from "./mailbox";

export { Account, CreateBrake, Mailbox };

/**
 * The `simple.period` of the `[[ratelimits]]` block, echoed as `Retry-After`.
 * Not exported: workerd refuses a named export from the entry module that is
 * not a handler or a class.
 */
const CREATE_PERIOD_SECONDS = 60;

const MAILBOX_ID = /^mbx_[A-Za-z0-9_-]{22}$/;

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

/**
 * `POST .../claim` (mailbox secret, checked first, and a relay pass): ties the mailbox to the pass's account, `204`.
 * `DELETE .../claim` (mailbox secret alone): unties it, `204`, also when it was not tied.
 */
async function claimRoute(req: Request, env: Env, stub: DurableObjectStub<Mailbox>, mailbox: string): Promise<Response> {
  if (req.method !== "POST" && req.method !== "DELETE") return refuse(404, "not_found");
  const secret = /^Bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim())?.[1];
  if (!secret) return refuse(401, "unauthorized");
  let refused: TieRefusal | null;
  if (req.method === "DELETE") refused = await stub.untie(secret, mailbox);
  else {
    if (!req.headers.has(ACCOUNT_HEADER)) return refuse(401, "pass_required");
    // The mailbox's own secret first: no pass is read, and no key fetched, for a caller who does not hold the mailbox.
    const notOwner = await stub.owner(secret);
    if (notOwner) return refuse(notOwner.status, notOwner.code);
    const presented = await presentedPass(req, passDeps(env));
    if ("refusal" in presented) return refuse(presented.refusal.status, presented.refusal.code);
    refused = await stub.claim(secret, presented.person!, mailbox);
  }
  return refused ? refuse(refused.status, refused.code) : new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const insecure = plainHttp(req);
    if (insecure) return insecure;
    const url = new URL(req.url);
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
      // Optional: with a relay pass the mailbox is made tied to that account, or not made at all.
      const presented = await presentedPass(req, passDeps(env));
      if ("refusal" in presented) return refuse(presented.refusal.status, presented.refusal.code);
      // Made through an RPC on the object, never a fetchable path: a client cannot reach creation under an id it picks.
      const id = mailboxId();
      const stub = env.MAILBOX.get(env.MAILBOX.idFromName(id));
      const made = presented.person ? await stub.create(hash, { person: presented.person, mailbox: id }) : await stub.create(hash);
      if (made === true) return json({ mailbox_id: id }, 201);
      if (made === false) return refuse(500, "internal_error", "The mailbox could not be made.");
      return refuse(made.status, made.code);
    }
    const match = /^\/v1\/mailboxes\/([^/]+)(\/.+)$/.exec(url.pathname);
    if (!match) return refuse(404, "not_found");
    if (!MAILBOX_ID.test(match[1]!)) return refuse(404, "mailbox_not_found");
    const stub = env.MAILBOX.get(env.MAILBOX.idFromName(match[1]!));
    if (match[2] === "/claim") return claimRoute(req, env, stub, match[1]!);
    const route = routeOf(req.method, match[2]!);
    if (!route) return refuse(404, "not_found");
    if (route.auth && !/^Bearer\s+\S+$/i.test((req.headers.get("authorization") ?? "").trim())) return refuse(401, "unauthorized");
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await cappedBody(req, route.max);
    if (body === null) return refuse(413, "body_too_large");
    // No other route reads the pass, and it never reaches a mailbox object.
    const headers = new Headers(req.headers);
    headers.delete(ACCOUNT_HEADER);
    return stub.fetch(`https://mailbox${match[2]}${url.search}`, { method: req.method, headers, body });
  },
} satisfies ExportedHandler<Env>;
