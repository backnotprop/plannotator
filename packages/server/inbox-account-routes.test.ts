/**
 * Settings → Accounts → Plannotator's routes (inbox-account-routes.ts) in process, against a stand-in sign-in service
 * (tests/helpers/stand-in-sign-in.ts) and a stub relay. What regresses: the row and its routes showing while signing in
 * is off (not live, no test site) to a computer not signed in; a second sign-in started over a signed-in computer; a
 * mailbox tied to another account not said; a sign-out not saying what it disconnected. No browser opens (the
 * stand-in plays it); nothing leaves loopback.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxDevices } from "@plannotator/shared/inbox/devices";
import { standInSignIn } from "../../tests/helpers/stand-in-sign-in";
import { ACCOUNT_CONFLICT_WORDS, createInboxAccountRoutes } from "./inbox-account-routes";
import { fileVault } from "./inbox-secret-vault";
import { createPlannotatorAccount } from "./plannotator-account";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

const SESSION = "0".repeat(32);

function world(options: { site?: boolean; live?: boolean; vaultWontSave?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-account-routes-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = standInSignIn();
  cleanup.push(() => service.stop());
  const files = fileVault(join(dataDir, "inbox", "secrets"));
  // `vaultWontSave`: the vault refuses to keep the key, as a locked Keychain does.
  const vault = options.vaultWontSave ? { ...files, set: async () => Promise.reject(new Error("The Keychain did not save it.")) } : files;
  const make = (site: boolean, live: boolean) =>
    createPlannotatorAccount({ dataDir, env: site ? { PLANNOTATOR_ACCOUNT_URL: service.origin } : {}, vault, live });
  const account = make(options.site ?? true, options.live ?? false);
  const relay = { conflict: false, changed: 0 };
  const routes = createInboxAccountRoutes({
    account,
    serverSession: SESSION,
    json: (body, status = 200) => Response.json(body, { status }),
    readBody: async (req) => ((await req.json().catch(() => ({}))) as Record<string, unknown>) ?? {},
    openBrowser: service.browse,
    browserHere: () => true,
    computerName: () => "Studio",
    relay: () => ({ accountChanged: () => void (relay.changed += 1), accountRequired: () => false, accountConflict: () => relay.conflict }),
    fetch: (url, init) => fetch(url, init),
  });
  const call = async (path: string, body?: Record<string, unknown>) => {
    const req = new Request(`http://127.0.0.1${path}`, body ? { method: "POST", body: JSON.stringify({ serverSession: SESSION, ...body }) } : {});
    const answer = await routes.route(req, path, "local");
    return answer ? ((await answer.json()) as Record<string, unknown>) : null;
  };
  /** Sign in through the row (the stand-in plays the browser) and wait for it to finish. */
  const signIn = async () => {
    await call("/api/inbox/account/sign-in", {});
    for (let i = 0; i < 300 && !account.signedIn(); i++) await Bun.sleep(10);
    expect(account.signedIn()).toBe(true);
  };
  return { dataDir, service, account, relay, call, signIn, make };
}

test("off (not live, no test site), not signed in: the read answers 200 `off` (the window draws no row, and logs no failed request); the POSTs are absent", async () => {
  const w = world({ site: false });
  const read = await createInboxAccountRoutes({
    account: w.make(false, false),
    serverSession: SESSION,
    json: (body, status = 200) => Response.json(body, { status }),
    readBody: async () => ({}),
    openBrowser: async () => false,
    browserHere: () => true,
    computerName: () => "Studio",
    relay: () => null,
  }).route(new Request("http://127.0.0.1/api/inbox/account"), "/api/inbox/account", "local");
  expect(read?.status).toBe(200);
  expect(await read?.json()).toEqual({ state: "off" });
  expect(await w.call("/api/inbox/account")).toEqual({ state: "off" });
  expect(await w.call("/api/inbox/account/sign-in", {})).toBeNull();
  expect(await w.call("/api/inbox/account/sign-out", {})).toBeNull();
  expect(w.service.calls).toHaveLength(0);
});

test("pointed at a test site, or live: the row is there, signed out, with nothing asked of the network", async () => {
  expect(await world({ site: true }).call("/api/inbox/account")).toEqual({ state: "signed_out", error: null, relay_needs_sign_in: false });
  const live = world({ site: false, live: true });
  expect(await live.call("/api/inbox/account")).toEqual({ state: "signed_out", error: null, relay_needs_sign_in: false });
  expect(live.service.calls).toHaveLength(0);
});

test("off, but signed in before: the row stays, and signing out works", async () => {
  const w = world();
  await w.signIn();
  const off = createInboxAccountRoutes({
    account: w.make(false, false),
    serverSession: SESSION,
    json: (body, status = 200) => Response.json(body, { status }),
    readBody: async () => ({ serverSession: SESSION }),
    openBrowser: async () => false,
    browserHere: () => true,
    computerName: () => "Studio",
    relay: () => null,
  });
  const view = async (path: string, method = "GET") => (await (await off.route(new Request(`http://127.0.0.1${path}`, { method }), path, "local"))!.json()) as { state: string };
  expect((await view("/api/inbox/account")).state).toBe("signed_in");
  expect((await view("/api/inbox/account/sign-out", "POST")).state).toBe("signed_out");
  expect(await view("/api/inbox/account")).toEqual({ state: "off" });
  expect(await off.route(new Request("http://127.0.0.1/api/inbox/account/sign-in", { method: "POST" }), "/api/inbox/account/sign-in", "local")).toBeNull();
});

test("signed in already: Sign in starts nothing (no second key), and the row shows who", async () => {
  const w = world();
  await w.signIn();
  const logins = w.service.calls.filter((c) => c.path === "/cli/login").length;
  const view = await w.call("/api/inbox/account/sign-in", { code: true });
  expect(view).toMatchObject({ state: "signed_in", email: "charlie@acme.example" });
  await Bun.sleep(50);
  expect(w.service.calls.filter((c) => c.path === "/cli/login" || c.path === "/cli/device/code")).toHaveLength(logins);
  expect(w.service.keys.size).toBe(1);
});

test("a sign-in this computer could not keep (the vault refused it) says so, never that the service refused it", async () => {
  const w = world({ vaultWontSave: true });
  await w.call("/api/inbox/account/sign-in", {});
  let view: Record<string, unknown> | null = null;
  for (let i = 0; i < 300 && !view?.error; i++) {
    await Bun.sleep(10);
    view = await w.call("/api/inbox/account");
  }
  expect(view).toMatchObject({ state: "signed_out", error: "Couldn't save the sign-in on this computer. Try again." });
  expect(w.account.signedIn()).toBe(false);
});

test("a mailbox tied to another account is said in the row in plain words", async () => {
  const w = world();
  await w.signIn();
  w.relay.conflict = true;
  expect(await w.call("/api/inbox/account")).toMatchObject({ state: "signed_in", relay_conflict: ACCOUNT_CONFLICT_WORDS });
});

test("sign-out says what it disconnected: phones in a tied mailbox; nothing extra when there were none; the service unreached", async () => {
  const w = world();
  await w.signIn();
  expect(await w.call("/api/inbox/account/sign-out", {})).toEqual({ state: "signed_out", error: null, relay_needs_sign_in: false });
  await w.signIn();
  InboxDevices.open(w.dataDir).add({ id: "dev_phone", name: "iPhone", platform: "ios", token: "tok_x", secret: "s", at: new Date().toISOString() });
  writeFileSync(join(w.dataDir, "inbox", "relay.json"), JSON.stringify({ v: 1, url: "http://127.0.0.1:9", mailbox_id: "mbx", secret: "x", account: { sub: "usr_charlie", sid: "sin_1" } }));
  expect(await w.call("/api/inbox/account/sign-out", {})).toMatchObject({ state: "signed_out", error: null, note: "Signed out. Phones paired with this computer were disconnected; pair them again to use them." });
  await w.signIn();
  w.service.mode.down = true;
  expect(await w.call("/api/inbox/account/sign-out", {})).toMatchObject({ state: "signed_out", error: "Signed out on this computer. Couldn't reach the sign-in service to end the sign-in there." });
});
