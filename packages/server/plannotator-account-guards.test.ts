/**
 * Computer sign-in's guards against a stand-in sign-in service (tests/helpers/stand-in-sign-in.ts) that misbehaves:
 * a redirect is never followed (the key, the code and the PKCE verifier stay with the sign-in origin, and another
 * host's 401 never signs out); an origin read back from account.json is checked again; the device flow's polling is
 * bounded and its link must be on the sign-in origin's host; names are printed without control characters; the
 * browser flow's timeout says so. Nothing leaves loopback; no browser opens (the stand-in plays it).
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { standInSignIn } from "../../tests/helpers/stand-in-sign-in";
import { fileVault } from "./inbox-secret-vault";
import { ACCOUNT_META_FILE, ACCOUNT_REFUSED, createPlannotatorAccount } from "./plannotator-account";
import { browserSignIn, deviceSignIn, SIGN_IN_WORDS, SignInError, type DeviceCode } from "./plannotator-account-login";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

/** Another host a redirect points at: it records what reached it, and answers 401 to everything. */
function elsewhere() {
  const seen: { path: string; auth: string | null; body: string }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body: await req.text() });
      return Response.json({ error: "unauthorized" }, { status: 401 });
    },
  });
  cleanup.push(() => server.stop(true));
  return { origin: `http://localhost:${server.port}`, seen };
}

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-account-guards-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = standInSignIn();
  cleanup.push(() => service.stop());
  const secrets = join(dataDir, "inbox", "secrets");
  const account = createPlannotatorAccount({ dataDir, env: { PLANNOTATOR_ACCOUNT_URL: service.origin }, vault: fileVault(secrets) });
  const signIn = async () => account.saveKey(await browserSignIn({ origin: service.origin, computerName: "Studio", open: service.browse }), service.origin);
  return { dataDir, service, account, signIn };
}

test("a 307 or 302 from the sign-in origin on /v1/*: not followed, the key kept, the call refused in plain words", async () => {
  for (const status of [307, 302]) {
    const w = world();
    const other = elsewhere();
    await w.signIn();
    w.service.mode.redirect = { status, to: other.origin };
    await expect(w.account.me()).rejects.toThrow(ACCOUNT_REFUSED);
    await expect(w.account.relayToken()).rejects.toThrow(ACCOUNT_REFUSED);
    // Another host's 401 never signs this computer out, and the key never reached it.
    expect(w.account.signedIn()).toBe(true);
    expect(other.seen).toHaveLength(0);
  }
});

test("a redirect on /cli/token or the device flow: the code and the PKCE verifier are never sent to its target", async () => {
  const w = world();
  const other = elsewhere();
  w.service.mode.redirect = { status: 307, to: other.origin };
  const browser = await browserSignIn({ origin: w.service.origin, computerName: "Studio", open: w.service.browse }).catch((e: SignInError) => e);
  expect((browser as SignInError).reason).toBe("refused");
  expect((browser as SignInError).message).toBe(SIGN_IN_WORDS.refused);
  const device = await deviceSignIn({ origin: w.service.origin, computerName: "Studio", onCode: () => {}, sleep: async () => {} }).catch((e: SignInError) => e);
  expect((device as SignInError).reason).toBe("refused");
  expect(other.seen).toHaveLength(0);
  expect(w.account.signedIn()).toBe(false);
});

test("an origin in account.json that is plain http to another machine is not called: the computer reads as signed out", async () => {
  const w = world();
  await w.signIn();
  const path = join(w.dataDir, ACCOUNT_META_FILE);
  const meta = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...meta, origin: "http://10.0.0.5:8787" }));
  const before = w.service.calls.length;
  expect(w.account.signedIn()).toBe(false);
  expect(await w.account.me()).toBeNull();
  expect(await w.account.relayToken()).toBeNull();
  expect(w.service.calls.length).toBe(before);
});

test("device flow: the polling interval stays between 1 and 60 seconds, and the flow lasts at most 15 minutes", async () => {
  const w = world();
  const waits: number[] = [];
  let clock = 0;
  const run = () =>
    deviceSignIn({ origin: w.service.origin, computerName: "", onCode: () => {}, now: () => clock, sleep: async (ms) => void (waits.push(ms), (clock += ms)) }).catch((e: SignInError) => e.reason);
  w.service.mode.deviceTiming = { interval: 0.001, expires_in: 86_400 };
  w.service.mode.device = ["authorization_pending"];
  expect(await run()).toBe("expired");
  expect(Math.min(...waits)).toBe(1000);
  expect(clock).toBeLessThanOrEqual(15 * 60_000 + 1000);
  waits.length = 0;
  clock = 0;
  w.service.mode.deviceTiming = { interval: 3600, expires_in: 600 };
  w.service.mode.device = ["slow_down"];
  expect(await run()).toBe("expired");
  expect(Math.max(...waits)).toBe(60_000);
});

test("device flow: a verification link off the sign-in origin's host, or not https, is not shown; the origin is, with the code", async () => {
  const w = world();
  const codes: DeviceCode[] = [];
  const run = () => deviceSignIn({ origin: w.service.origin, computerName: "", onCode: (c) => codes.push(c), sleep: async () => {} });
  w.service.mode.verificationUri = "https://phish.example/device?user_code=WDJB-MJHT";
  await run();
  w.service.mode.verificationUri = "javascript:alert(1)";
  await run();
  w.service.mode.verificationUri = null;
  await run();
  expect(codes.map((c) => [c.verification_uri, c.verification_uri_complete])).toEqual([
    [w.service.origin, w.service.origin],
    [w.service.origin, w.service.origin],
    [`${w.service.origin}/device`, `${w.service.origin}/device?user_code=WDJB-MJHT`],
  ]);
  expect(codes.every((c) => c.user_code === "WDJB-MJHT")).toBe(true);
});

test("a name with a terminal escape is kept without its control characters", async () => {
  const w = world();
  w.service.mode.name = "Charlie\u001b]0;owned\u0007 Dunn\u009b";
  expect((await w.signIn()).name).toBe("Charlie]0;owned Dunn");
});

test("the browser flow's timeout says it timed out, not that a code expired", async () => {
  const w = world();
  const error = await browserSignIn({ origin: w.service.origin, computerName: "Studio", open: async () => true, timeoutMs: 20 }).catch((e: SignInError) => e);
  expect((error as SignInError).reason).toBe("timedOut");
  expect((error as SignInError).message).toBe("Sign-in timed out. Start again.");
});
