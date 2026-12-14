/**
 * A world for the computer's side of tying a relay mailbox to an account (handbook, "Relay and sign-in contract",
 * section "Tying mailboxes and phones to an account"), all on loopback: a stand-in relay that speaks the contract's
 * answers, a stand-in sign-in service (stand-in-sign-in.ts) that hands out relay passes, this computer's account
 * module with its vault in a file under a temp data dir, the relay client, and the phone door (inbox-devices.ts) wired
 * to it the way inbox.ts wires them. Nothing leaves loopback; no browser opens (the stand-in plays it).
 *
 * The stand-in relay, per the contract: a device PUT with a pass ties the device to that pass's `sub` and `sid`
 * (403 `wrong_account` when the mailbox is tied to another `sub`); without one, a device already registered keeps its
 * tie, and a first registration in a tied mailbox gets 401 `account_required`. A claim by another `sub` than the tie's
 * is 409 `account_conflict`; `DELETE .../claim` unties. `state.put`, `state.claim` and `state.create` override the
 * answer (a 503, a 403, a redirect).
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { InboxDevices } from "../../packages/shared/inbox/devices";
import { InboxStore } from "../../packages/shared/inbox/store";
import { createInboxDevices } from "../../packages/server/inbox-devices";
import { fileVault } from "../../packages/server/inbox-secret-vault";
import { createInboxRelay } from "../../packages/server/inbox-relay";
import { createPlannotatorAccount } from "../../packages/server/plannotator-account";
import { browserSignIn } from "../../packages/server/plannotator-account-login";
import { standInSignIn } from "./stand-in-sign-in";

export async function waitFor(check: () => boolean, problem: string, ms = 3_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(problem);
    await Bun.sleep(10);
  }
}

export interface Seen {
  method: string;
  path: string;
  auth: string | null;
  pass: string | null;
}

/** A phone's own relay pass (a JWT's shape; the stand-in relay reads its claims without checking them). */
export const phonePass = (sub: string, sid = `ses_${randomBytes(4).toString("hex")}`) =>
  `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ sub, sid })).toString("base64url")}.c2ln`;

const claimsOf = (pass: string | null): { sub?: string; sid?: string } => {
  try {
    return pass ? (JSON.parse(Buffer.from(pass.split(".")[1] ?? "", "base64url").toString() || "{}") as { sub?: string; sid?: string }) : {};
  } catch {
    return {};
  }
};

export function relayAccountWorld(cleanup: (() => void)[], options: { phones?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-relay-account-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = standInSignIn();
  cleanup.push(() => service.stop());
  const account = createPlannotatorAccount({ dataDir, env: { PLANNOTATOR_ACCOUNT_URL: service.origin }, vault: fileVault(join(dataDir, "inbox", "secrets")) });
  const seen: Seen[] = [];
  const relayState = {
    tiedTo: null as string | null,
    /** Each device's tie at the relay: the `sub` and `sid` of the pass it was registered with. */
    ties: new Map<string, { sub?: string; sid?: string }>(),
    removed: new Set<string>(),
    helloRemoved: [] as string[],
    put: null as null | ((dev: string, pass: string | null) => Response | Promise<Response> | null),
    claim: null as null | (() => Response),
    /** Answers a create (with the pass it carried) instead of the stand-in; null: made as usual. */
    create: null as null | ((pass: string | null) => Response | null),
  };
  let inbox: ServerWebSocket<unknown> | null = null;
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      const pass = req.headers.get("x-plannotator-account");
      seen.push({ method: req.method, path, auth: req.headers.get("authorization"), pass });
      if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      if (req.method === "POST" && path === "/v1/mailboxes") {
        const override = relayState.create?.(pass);
        if (override) return override;
        relayState.tiedTo = claimsOf(pass).sub ?? null;
        return Response.json({ mailbox_id: "mbx_test" }, { status: 201 });
      }
      if (req.method === "POST" && path === "/v1/mailboxes/mbx_test/claim") {
        if (relayState.claim) return relayState.claim();
        if (!pass) return Response.json({ code: "unauthorized" }, { status: 401 });
        if (relayState.tiedTo && claimsOf(pass).sub !== relayState.tiedTo) return Response.json({ code: "account_conflict" }, { status: 409 });
        relayState.tiedTo = claimsOf(pass).sub ?? null;
        return new Response(null, { status: 204 });
      }
      if (req.method === "DELETE" && path === "/v1/mailboxes/mbx_test/claim") {
        relayState.tiedTo = null;
        return new Response(null, { status: 204 });
      }
      if (req.method === "PUT") {
        const dev = path.split("/").pop()!;
        const override = await relayState.put?.(dev, pass);
        if (override) return override;
        if (relayState.removed.has(dev)) return Response.json({ error: "device removed", code: "device_removed" }, { status: 409 });
        if (pass) {
          const claims = claimsOf(pass);
          if (relayState.tiedTo && claims.sub !== relayState.tiedTo) return Response.json({ code: "wrong_account" }, { status: 403 });
          relayState.ties.set(dev, claims);
        } else if (relayState.tiedTo && !relayState.ties.has(dev)) return Response.json({ error: "account required", code: "account_required" }, { status: 401 });
        else if (!relayState.ties.has(dev)) relayState.ties.set(dev, {});
        return Response.json({ device_id: dev });
      }
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      return new Response("not here", { status: 404 });
    },
    websocket: {
      open(ws) {
        inbox = ws;
        ws.send(JSON.stringify({ type: "hello", version: "1.1", devices: [], ...(relayState.helloRemoved.length ? { removed: relayState.helloRemoved } : {}) }));
      },
      message() {},
    },
  });
  cleanup.push(() => relay.stop(true));
  const store = InboxStore.open(dataDir);
  // The phone door, wired to the relay client as inbox.ts wires them; or, without `phones`, the store alone.
  let client!: ReturnType<typeof createInboxRelay>;
  const door = options.phones
    ? createInboxDevices({
        dataDir,
        serverSession: "0".repeat(32),
        port: () => 1,
        registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" }),
        readBody: async (req) => (await req.json()) as Record<string, unknown>,
        dispatch: async () => Response.json({}),
        relay: {
          paired: (device, accountToken) => client.paired(device, accountToken),
          admit: (candidate, secret, accountToken) => client.admit(candidate, secret, accountToken),
          carry: () => client.carry(),
          revoked: (device) => client.revoked(device),
        },
      })
    : null;
  const devices = door?.devices ?? InboxDevices.open(dataDir);
  client = createInboxRelay({ dataDir, store, devices, payload: () => ({}), apply: async () => Response.json({}), url: `http://127.0.0.1:${relay.port}`, log: () => {}, account, dropDevice: door?.dropDevice });
  cleanup.push(() => client.stop());
  const phone = (platform = "ios") => devices.add({ id: `dev_${randomBytes(8).toString("hex")}`, name: "Phone", platform, token: `tok_${randomBytes(8).toString("hex")}`, secret: randomBytes(32).toString("base64url"), at: new Date().toISOString() });
  const signIn = async () => account.saveKey(await browserSignIn({ origin: service.origin, computerName: "Studio", open: service.browse }), service.origin!);
  const relayFile = () => JSON.parse(readFileSync(join(dataDir, "inbox", "relay.json"), "utf8")) as { account?: { sub: string; sid: string } };
  const puts = (dev?: string) => seen.filter((s) => s.method === "PUT" && (dev === undefined || s.path.endsWith(`/${dev}`)));
  const claims = () => seen.filter((s) => s.path.endsWith("/claim"));
  const socketOpen = () => inbox !== null;
  const dropSocket = () => {
    inbox?.close();
    inbox = null;
  };
  /** The window makes a pairing code (POST /api/inbox/pairing); its six digits. */
  const offer = async (): Promise<string> => {
    const url = new URL("http://127.0.0.1/api/inbox/pairing");
    const made = (await (await door!.windowRoute(new Request(url, { method: "POST", body: JSON.stringify({ serverSession: "0".repeat(32) }) }), url))!.json()) as { offer: { code: string } };
    return made.offer.code;
  };
  /** What the window reads of the last code: its state and what reached the door. */
  const offerView = async () => {
    const url = new URL("http://127.0.0.1/api/inbox/pairing");
    return ((await (await door!.windowRoute(new Request(url), url))!.json()) as { offer: { state: string; attempts: { result: string; reason?: string }[] } }).offer;
  };
  /** A phone pairs at the door with the six digits (and its own pass). */
  const pair = async (code: string, accountToken?: string) => {
    const url = new URL("http://127.0.0.1/api/inbox/device/pair");
    const answer = await door!.door(new Request(url, { method: "POST", body: JSON.stringify({ code, name: "iPhone", platform: "ios", ...(accountToken ? { account_token: accountToken } : {}) }) }), url);
    return { status: answer.status, body: (await answer.json()) as { code?: string; error?: string; device?: { id: string } } };
  };
  /** The relay goes away: nothing answers at its address. */
  const relayDown = () => relay.stop(true);
  return { dataDir, service, account, seen, relayState, client, door, devices, phone, signIn, relayFile, puts, claims, socketOpen, dropSocket, offer, offerView, pair, relayDown };
}
