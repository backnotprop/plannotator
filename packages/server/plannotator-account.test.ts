/**
 * Computer sign-in against a stand-in sign-in service (tests/helpers/stand-in-sign-in.ts): the browser flow with its
 * loopback listener and PKCE, the device code flow and its polling answers, where the key is kept (the vault's file
 * store under a temp data dir, never the real Keychain), `/v1/me`, sign-out, a 401 forgetting the key, and the relay
 * pass's cache. No browser opens: the stand-in plays the browser. Nothing leaves loopback.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { standInSignIn } from "../../tests/helpers/stand-in-sign-in";
import { fileVault } from "./inbox-secret-vault";
import { ACCOUNT_META_FILE, ACCOUNT_SIGN_IN_LIVE, ACCOUNT_VAULT_ACCOUNT, accountOrigin, createPlannotatorAccount, PLANNOTATOR_ACCOUNT_ORIGIN, RELAY_PASS_MARGIN_MS } from "./plannotator-account";
import { browserSignIn, deviceSignIn, SignInError } from "./plannotator-account-login";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
});

function world() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-account-"));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const service = standInSignIn();
  cleanup.push(() => service.stop());
  const secrets = join(dataDir, "inbox", "secrets");
  let clock = Date.now();
  const account = createPlannotatorAccount({ dataDir, env: { PLANNOTATOR_ACCOUNT_URL: service.origin }, vault: fileVault(secrets), now: () => clock });
  return { dataDir, secrets, service, account, advance: (ms: number) => (clock += ms) };
}

/** Every file under `dir` but the vault's, whole. */
function filesOutside(dir: string, skip: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, name);
    if (!path.startsWith(skip) && statSync(path).isFile()) out.push(readFileSync(path, "utf8"));
  }
  return out;
}

const signInByBrowser = async (w: ReturnType<typeof world>) => {
  const key = await browserSignIn({ origin: w.service.origin, computerName: "Studio", open: w.service.browse });
  return w.account.saveKey(key, w.service.origin);
};

test("tests never reach a real sign-in address: the preload pins it to a closed port, and only https or loopback is taken", () => {
  expect(process.env.PLANNOTATOR_ACCOUNT_URL).toBe("http://127.0.0.1:9");
  expect(accountOrigin({ PLANNOTATOR_ACCOUNT_URL: "http://10.0.0.5:8787" }, true)).toBeNull();
  expect(accountOrigin({ PLANNOTATOR_ACCOUNT_URL: "https://signin.example/" })).toBe("https://signin.example");
});

test("signing in is off until the real site is live: no origin without PLANNOTATOR_ACCOUNT_URL, production once live", () => {
  expect(accountOrigin({})).toBe(ACCOUNT_SIGN_IN_LIVE ? PLANNOTATOR_ACCOUNT_ORIGIN : null);
  expect(accountOrigin({}, false)).toBeNull();
  // Production sign-ins go to the account service's own host (the relay trusts passes from it alone).
  expect(accountOrigin({}, true)).toBe("https://app.plannotator.ai");
  expect(accountOrigin({ PLANNOTATOR_ACCOUNT_URL: "http://127.0.0.1:4100" }, false)).toBe("http://127.0.0.1:4100");
});

test("off, a computer signed in before keeps working: available, its key, its origin", async () => {
  const w = world();
  await signInByBrowser(w);
  const off = createPlannotatorAccount({ dataDir: w.dataDir, env: {}, vault: fileVault(w.secrets), live: false });
  expect(off.origin()).toBeNull();
  expect(off.available()).toBe(true);
  expect((await off.me())?.email).toBe("charlie@acme.example");
  await off.signOut();
  expect(off.available()).toBe(false);
});

test("browser sign-in: loopback redirect, PKCE checked by the service, computer_name sent; the key goes to the vault and nowhere else", async () => {
  const w = world();
  const me = await signInByBrowser(w);
  expect(me).toEqual({ id: "usr_charlie", name: "Charlie Dunn", email: "charlie@acme.example", computer: { id: expect.stringMatching(/^sin_/), name: "Studio" } });
  const token = w.service.calls.find((c) => c.path === "/cli/token")!;
  expect(token.form.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  expect(token.form.code_verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/);
  expect(token.form.computer_name).toBe("Studio");
  expect(w.account.signedIn()).toBe(true);
  const key = await w.account.computerKey();
  expect(key).toMatch(/^pct_/);
  expect(await fileVault(w.secrets).get(ACCOUNT_VAULT_ACCOUNT)).toBe(key);
  expect(await w.account.accountHeaders()).toEqual({ Authorization: `Bearer ${key}` });
  const meta = join(w.dataDir, ACCOUNT_META_FILE);
  expect(statSync(meta).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(meta, "utf8"))).toMatchObject({ v: 1, origin: w.service.origin, account_id: "usr_charlie", computer_name: "Studio" });
  for (const text of filesOutside(w.dataDir, w.secrets)) expect(text).not.toContain("pct_");
});

test("browser sign-in: a redirect with another state is refused and the listener keeps waiting; a busy port is passed over", async () => {
  const w = world();
  const busy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("taken") });
  cleanup.push(() => busy.stop(true));
  let refused = 0;
  const key = await browserSignIn({
    origin: w.service.origin,
    computerName: "Studio",
    ports: [busy.port],
    open: async (url) => {
      const redirect = new URL(url).searchParams.get("redirect_uri")!;
      expect(new URL(redirect).port).not.toBe(String(busy.port));
      const forged = await fetch(`${redirect}?state=not-this-one&code=plc_forged`);
      refused = forged.status;
      return w.service.browse(url);
    },
  });
  expect(refused).toBe(400);
  expect(key).toMatch(/^pct_/);
  expect(w.service.calls.filter((c) => c.path === "/cli/token")).toHaveLength(1);
});

test("browser sign-in: Cancel in the browser stops it, and nothing is kept", async () => {
  const w = world();
  w.service.mode.browser = "cancel";
  const error = await browserSignIn({ origin: w.service.origin, computerName: "Studio", open: w.service.browse }).catch((e) => e);
  expect(error).toBeInstanceOf(SignInError);
  expect((error as SignInError).reason).toBe("cancelled");
  expect(w.account.signedIn()).toBe(false);
});

const device = (w: ReturnType<typeof world>, waits: number[], now?: () => number) =>
  deviceSignIn({ origin: w.service.origin, computerName: "Studio", onCode: (code) => waits.push(-code.user_code.length), sleep: async (ms) => void waits.push(ms), now });

test("device code: pending then approved; slow_down adds five seconds to the interval", async () => {
  const w = world();
  w.service.mode.device = ["authorization_pending", "slow_down", "authorization_pending", "approve"];
  const waits: number[] = [];
  const key = await device(w, waits);
  expect(waits).toEqual([-9, 5000, 5000, 10000, 10000]);
  expect(w.service.calls.filter((c) => c.path === "/cli/device/token").every((c) => c.form.computer_name === "Studio")).toBe(true);
  expect((await w.account.saveKey(key, w.service.origin)).computer.name).toBe("Studio");
});

test("device code: denied stops; expired stops; a busy service says so; a 503 while polling is waited out", async () => {
  const w = world();
  const reason = (p: Promise<string>) => p.then(() => "signed in", (e: SignInError) => e.reason);
  w.service.mode.device = ["authorization_pending", "access_denied"];
  expect(await reason(device(w, []))).toBe("denied");
  w.service.mode.device = ["expired_token"];
  expect(await reason(device(w, []))).toBe("expired");
  // Ten minutes pass with no answer: expired, without asking again.
  let clock = 0;
  w.service.mode.device = ["authorization_pending"];
  expect(await reason(deviceSignIn({ origin: w.service.origin, computerName: "", onCode: () => {}, now: () => clock, sleep: async (ms) => void (clock += ms * 200) }))).toBe("expired");
  w.service.mode.device = ["503", "approve"];
  expect(await reason(device(w, []))).toBe("signed in");
  w.service.mode.deviceBusy = true;
  expect(await reason(device(w, []))).toBe("busy");
  expect(w.account.signedIn()).toBe(false);
});

test("me answers who is signed in; a 401 (removed elsewhere) forgets the key and the metadata, and nothing else breaks", async () => {
  const w = world();
  await signInByBrowser(w);
  expect((await w.account.me())?.email).toBe("charlie@acme.example");
  const key = (await w.account.computerKey())!;
  w.service.remove(key);
  expect(await w.account.me()).toBeNull();
  expect(w.account.signedIn()).toBe(false);
  expect(await fileVault(w.secrets).get(ACCOUNT_VAULT_ACCOUNT)).toBeNull();
  expect(await w.account.relayToken()).toBeNull();
  expect(await w.account.accountHeaders()).toBeNull();
});

test("a relay pass that answers 401 forgets the key too", async () => {
  const w = world();
  await signInByBrowser(w);
  w.service.remove((await w.account.computerKey())!);
  expect(await w.account.relayToken()).toBeNull();
  expect(w.account.signedIn()).toBe(false);
});

test("a relay pass answered 429: quietly none, still signed in, and not asked for again until its Retry-After has passed", async () => {
  const w = world();
  await signInByBrowser(w);
  w.service.mode.passBusy = true;
  expect(await w.account.relayToken()).toBeNull();
  expect(w.account.signedIn()).toBe(true);
  const asked = () => w.service.calls.filter((call) => call.path === "/v1/relay-token").length;
  expect(asked()).toBe(1);
  w.service.mode.passBusy = false;
  w.advance(59 * 60_000);
  expect(await w.account.relayToken()).toBeNull();
  expect(asked()).toBe(1);
  w.advance(2 * 60_000);
  expect(await w.account.relayToken()).toMatch(/^ey/);
  expect(asked()).toBe(2);
  expect(w.service.calls.filter((call) => call.path === "/v1/relay-token").every((call) => call.method === "POST" && call.auth?.startsWith("Bearer pct_"))).toBe(true);
});

test("sign-out tells the service, then forgets the key; with the service down it still forgets it", async () => {
  const w = world();
  await signInByBrowser(w);
  const key = (await w.account.computerKey())!;
  expect(await w.account.signOut()).toMatchObject({ reached: true });
  expect(w.service.keys.has(key)).toBe(false);
  expect(w.account.signedIn()).toBe(false);
  await signInByBrowser(w);
  w.service.mode.down = true;
  expect(await w.account.signOut()).toMatchObject({ reached: false });
  expect(w.account.signedIn()).toBe(false);
  expect(await fileVault(w.secrets).get(ACCOUNT_VAULT_ACCOUNT)).toBeNull();
});

test("the service unreachable: me says so in one line and keeps the key", async () => {
  const w = world();
  await signInByBrowser(w);
  w.service.mode.down = true;
  await expect(w.account.me()).rejects.toThrow("Couldn't reach the sign-in service.");
  expect(w.account.signedIn()).toBe(true);
});

test("relay passes: one request for many callers at once, kept until a minute before they end, then asked for again", async () => {
  const w = world();
  await signInByBrowser(w);
  const at = Date.now();
  w.service.setNow(() => Math.floor(at / 1000));
  const [a, b, c] = await Promise.all([w.account.relayToken(), w.account.relayToken(), w.account.relayToken()]);
  expect(w.service.passes()).toBe(1);
  expect(a).toBe(b);
  expect(b).toBe(c);
  w.advance(15 * 60_000 - RELAY_PASS_MARGIN_MS - 5_000);
  expect(await w.account.relayToken()).toBe(a);
  expect(w.service.passes()).toBe(1);
  w.advance(10_000);
  const next = await w.account.relayToken();
  expect(w.service.passes()).toBe(2);
  expect(next).not.toBe(a);
  expect(w.service.calls.filter((call) => call.path === "/v1/relay-token").every((call) => call.auth?.startsWith("Bearer pct_"))).toBe(true);
});
