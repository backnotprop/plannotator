/**
 * The computer's side of tying a relay mailbox to an account (handbook, "Relay and sign-in contract", section "Tying
 * mailboxes and phones to an account"; adr/implementation/inbox-mobile.md, section 4, "Accounts"). A loopback
 * stand-in relay speaks the contract's answers (claim, `401 account_required` on a tied mailbox, `409
 * device_removed`, `hello.removed`); a stand-in sign-in service (tests/helpers/stand-in-sign-in.ts) hands out the
 * relay passes. Signed out, everything is as before: no header, no claim. Nothing leaves loopback.
 */
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { standInSignIn } from "../../tests/helpers/stand-in-sign-in";
import { fileVault } from "./inbox-secret-vault";
import { createInboxRelay } from "./inbox-relay";
import { createPlannotatorAccount } from "./plannotator-account";
import { browserSignIn } from "./plannotator-account-login";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

async function waitFor(check: () => boolean, problem: string, ms = 3_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(problem);
    await Bun.sleep(10);
  }
}

interface Seen {
  method: string;
  path: string;
  auth: string | null;
  pass: string | null;
}

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-relay-account-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = standInSignIn();
  cleanup.push(() => service.stop());
  const account = createPlannotatorAccount({ dataDir, env: { PLANNOTATOR_ACCOUNT_URL: service.origin }, vault: fileVault(join(dataDir, "inbox", "secrets")) });
  const seen: Seen[] = [];
  /** The relay's side: the account the mailbox is tied to, devices a removal dropped, and the hello's `removed`. */
  const relayState = { tiedTo: null as string | null, removed: new Set<string>(), helloRemoved: [] as string[] };
  let inbox: ServerWebSocket<unknown> | null = null;
  const subOf = (pass: string | null) => (pass ? (JSON.parse(Buffer.from(pass.split(".")[1] ?? "", "base64url").toString() || "{}") as { sub?: string }).sub ?? "phone" : null);
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, server) {
      const path = new URL(req.url).pathname;
      const pass = req.headers.get("x-plannotator-account");
      seen.push({ method: req.method, path, auth: req.headers.get("authorization"), pass });
      if (path.endsWith("/socket")) return server.upgrade(req) ? undefined : new Response(null, { status: 400 });
      if (req.method === "POST" && path === "/v1/mailboxes") {
        relayState.tiedTo = subOf(pass);
        return Response.json({ mailbox_id: "mbx_test" }, { status: 201 });
      }
      if (req.method === "POST" && path === "/v1/mailboxes/mbx_test/claim") {
        if (!pass) return Response.json({ code: "unauthorized" }, { status: 401 });
        relayState.tiedTo = subOf(pass);
        return new Response(null, { status: 204 });
      }
      if (req.method === "PUT") {
        const dev = path.split("/").pop()!;
        if (relayState.removed.has(dev)) return Response.json({ error: "device removed", code: "device_removed" }, { status: 409 });
        if (relayState.tiedTo && !pass) return Response.json({ error: "account required", code: "account_required" }, { status: 401 });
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
  const devices = InboxDevices.open(dataDir);
  const client = createInboxRelay({ dataDir, store, devices, payload: () => ({}), apply: async () => Response.json({}), url: `http://127.0.0.1:${relay.port}`, log: () => {}, account });
  cleanup.push(() => client.stop());
  const phone = (platform = "ios") => devices.add({ id: `dev_${randomBytes(8).toString("hex")}`, name: "Phone", platform, token: `tok_${randomBytes(8).toString("hex")}`, secret: randomBytes(32).toString("base64url"), at: new Date().toISOString() });
  const signIn = async () => account.saveKey(await browserSignIn({ origin: service.origin, computerName: "Studio", open: service.browse }), service.origin);
  const relayFile = () => JSON.parse(readFileSync(join(dataDir, "inbox", "relay.json"), "utf8")) as { account?: { sub: string; sid: string } };
  const puts = (dev: string) => seen.filter((s) => s.method === "PUT" && s.path.endsWith(`/${dev}`));
  const claims = () => seen.filter((s) => s.path.endsWith("/claim"));
  const socketOpen = () => inbox !== null;
  const dropSocket = () => {
    inbox?.close();
    inbox = null;
  };
  return { dataDir, service, account, seen, relayState, client, devices, phone, signIn, relayFile, puts, claims, socketOpen, dropSocket };
}

test("signed out: the mailbox is made untied and phones register as before, with no account header and no claim", async () => {
  const w = world();
  const device = w.phone();
  expect(await w.client.paired(device)).toEqual({ url: expect.any(String), mailbox_id: "mbx_test" });
  w.client.start();
  await waitFor(w.socketOpen, "no socket");
  expect(w.seen.every((s) => s.pass === null)).toBe(true);
  expect(w.claims()).toHaveLength(0);
  expect(w.relayFile().account).toBeUndefined();
  expect(w.client.accountRequired()).toBe(false);
});

test("signed in after the mailbox was made: one claim with the pass and the mailbox secret, however often it reconnects", async () => {
  const w = world();
  await w.client.paired(w.phone());
  const me = await w.signIn();
  w.client.accountChanged();
  w.client.accountChanged();
  await waitFor(() => w.relayFile().account !== undefined, "never claimed");
  expect(w.relayFile().account).toEqual({ sub: "usr_charlie", sid: me.computer.id });
  w.client.start();
  await waitFor(w.socketOpen, "no socket");
  w.dropSocket();
  await Bun.sleep(50);
  const [claim] = w.claims();
  expect(w.claims()).toHaveLength(1);
  expect(claim!.auth).toStartWith("Bearer ");
  expect(claim!.auth).not.toContain("pct_");
  expect(claim!.pass).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  expect(w.service.passes()).toBe(1);
});

test("signed in when the first phone pairs: the mailbox is made tied, and no claim is needed", async () => {
  const w = world();
  await w.signIn();
  const device = w.phone();
  await w.client.paired(device, "phone-pass");
  expect(w.seen.find((s) => s.path === "/v1/mailboxes")?.pass).toMatch(/\./);
  expect(w.relayFile().account?.sub).toBe("usr_charlie");
  expect(w.claims()).toHaveLength(0);
  expect(w.puts(device.id)[0]!.pass).toBe("phone-pass");
});

test("a device PUT carries this computer's pass only while the mailbox is tied; a phone pairs with its own pass, used once", async () => {
  const w = world();
  const before = w.phone("agent");
  await w.client.paired(before);
  expect(w.puts(before.id)[0]!.pass).toBeNull();
  await w.signIn();
  w.client.accountChanged();
  await waitFor(() => w.relayFile().account !== undefined, "never claimed");
  const agent = w.phone("agent");
  await w.client.paired(agent);
  expect(w.puts(agent.id)[0]!.pass).toMatch(/\./);
  const phone = w.phone();
  expect(await w.client.paired(phone, "phone-pass")).toEqual({ url: expect.any(String), mailbox_id: "mbx_test" });
  expect(w.puts(phone.id).map((s) => s.pass)).toEqual(["phone-pass"]);
  // A phone with no pass of its own, on a tied mailbox: refused, and the phone is told why.
  expect(await w.client.paired(w.phone())).toEqual({ refused: "account_required" });
  expect(w.client.accountRequired()).toBe(false);
});

test("hello.removed: those devices are deleted here and never registered again", async () => {
  const w = world();
  const gone = w.phone();
  const keep = w.phone();
  // A removal dropped `gone` at the relay; the socket's next hello says so.
  w.relayState.helloRemoved = [gone.id];
  await w.client.paired(keep);
  await waitFor(() => w.devices.get(gone.id)?.revoked_at !== null, "the removed device is still here");
  expect(w.devices.secret(gone.id)).toBeNull();
  expect(w.devices.get(keep.id)?.revoked_at).toBeNull();
  await Bun.sleep(50);
  expect(w.puts(gone.id)).toHaveLength(0);
});

test("409 device_removed on a registration is final: the device is deleted here, with no retry", async () => {
  const w = world();
  const device = w.phone();
  await w.client.paired(device);
  w.relayState.removed.add(device.id);
  // The relay forgot it otherwise (its hello lists nothing), so the Inbox registers it again and hears 409.
  w.client.start();
  await waitFor(() => w.devices.get(device.id)?.revoked_at !== null, "the device was kept");
  w.dropSocket();
  await Bun.sleep(1_200);
  expect(w.puts(device.id)).toHaveLength(2);
});

test("a tied mailbox and no pass to give (signed out here, still tied at the relay): the window is told to sign in again", async () => {
  const w = world();
  await w.client.paired(w.phone());
  w.relayState.tiedTo = "usr_charlie";
  w.client.start();
  await waitFor(() => w.client.accountRequired(), "accountRequired never said");
  await w.signIn();
  expect(w.client.accountRequired()).toBe(false);
});

test("signing out unties the mailbox here: the next registration goes without a header", async () => {
  const w = world();
  await w.signIn();
  await w.client.paired(w.phone(), "phone-pass");
  expect(w.relayFile().account).toBeDefined();
  await w.account.signOut();
  w.client.accountChanged();
  expect(w.relayFile().account).toBeUndefined();
  w.relayState.tiedTo = null;
  const agent = w.phone("agent");
  await w.client.paired(agent);
  expect(w.puts(agent.id)[0]!.pass).toBeNull();
});
