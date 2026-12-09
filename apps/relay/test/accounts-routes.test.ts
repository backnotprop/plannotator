/**
 * The sign-in service's two removals, proved under `wrangler dev` against a
 * local stand-in for the service's JWKS (test/stand-in-sign-in.ts: keys made
 * for the run). The checks themselves are in test/accounts-verify.test.ts;
 * this proves them in the Worker and its Account objects: idempotent, any
 * order, refused without a trace, the JWKS read at most once a minute and
 * never through a redirect.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { JWKS_REFETCH_MS } from "../src/accounts/keys";
import { jwksServer, makeKey, personClaims, serviceClaims, signToken, type JwksServer, type TestKey } from "./stand-in-sign-in";
import { sleep, startRelay, type Json, type Relay } from "./wrangler-relay";

const newId = () => crypto.randomUUID();
const nowSeconds = () => Math.floor(Date.now() / 1000);

const remove = (relay: Relay, path: string, token: string | null) =>
  fetch(`${relay.url}/v1/accounts/${path}`, { method: "DELETE", headers: token === null ? {} : { Authorization: `Bearer ${token}` } });

/** What one user's Account object holds, read from wrangler dev's storage; null when it holds nothing. */
function accountRows(relay: Relay, user: string): { account: number; signIns: string[] } | null {
  const dir = join(relay.persist, "v3", "do", "plannotator-relay-Account");
  if (!existsSync(dir)) return null;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite")) {
    const db = new Database(join(dir, file), { readonly: true });
    try {
      let name: string | undefined;
      try {
        name = (db.query("SELECT name FROM __miniflare_do_name").get() as { name: string } | null)?.name;
      } catch {
        continue;
      }
      if (name !== user) continue;
      const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
      if (!tables.includes("sign_ins_removed")) return null;
      return {
        account: (db.query("SELECT COUNT(*) AS n FROM account_removed").get() as { n: number }).n,
        signIns: (db.query("SELECT sid FROM sign_ins_removed ORDER BY sid").all() as Json[]).map((row) => row.sid as string),
      };
    } finally {
      db.close();
    }
  }
  return null;
}

describe("the sign-in service's removals, under wrangler dev", () => {
  let relay: Relay;
  let jwks: JwksServer;
  let previous: TestKey;
  let current: TestKey;
  let next: TestKey;
  let later: TestKey;
  /** When the relay first read the JWKS (just before this). */
  let firstRead = 0;

  const accountToken = (user: string, key = current, over: Json = {}) => signToken(key, { ...serviceClaims(jwks.origin, user, "account:delete"), ...over });
  const signInToken = (user: string, key = current) => signToken(key, serviceClaims(jwks.origin, user, "device:remove"));

  beforeAll(async () => {
    [previous, current, next, later] = await Promise.all(["key-previous", "key-current", "key-next", "key-later"].map(makeKey)) as [TestKey, TestKey, TestKey, TestKey];
    jwks = jwksServer([previous, current]);
    relay = await startRelay("accounts", { SIGN_IN_ORIGIN: jwks.origin });
  }, 90_000);

  afterAll(async () => {
    await relay?.stop();
    jwks?.stop();
  });

  test("the keys are read once; the previous and the current key both sign; a key added inside the minute is not read yet", async () => {
    const user = newId();
    expect((await remove(relay, user, await accountToken(user, previous))).status).toBe(204);
    firstRead = Date.now();
    expect(jwks.hits()).toBe(1);
    expect((await remove(relay, user, await accountToken(user, current))).status).toBe(204);
    jwks.serve([previous, current, next]);
    expect((await remove(relay, user, await accountToken(user, next))).status).toBe(401);
    expect(jwks.hits()).toBe(1);
  }, 30_000);

  test("an account removal answers 204, and again on every repeat, the same token included", async () => {
    const user = newId();
    const token = await accountToken(user);
    for (let i = 0; i < 3; i++) {
      const answer = await remove(relay, user, token);
      expect(answer.status).toBe(204);
      expect(await answer.text()).toBe("");
    }
    expect((await remove(relay, user, await accountToken(user))).status).toBe(204);
    expect(accountRows(relay, user)).toEqual({ account: 1, signIns: [] });
  }, 30_000);

  test("sign-in removals answer 204 when duplicated, sent together, and before or after the account's", async () => {
    const user = newId();
    const [a, b] = [newId(), newId()] as [string, string];
    const together = await Promise.all([a, b, a, b, a].map(async (sid) => (await remove(relay, `${user}/sign-ins/${sid}`, await signInToken(user))).status));
    expect(together).toEqual([204, 204, 204, 204, 204]);
    expect((await remove(relay, user, await accountToken(user))).status).toBe(204);
    const late = newId();
    expect((await remove(relay, `${user}/sign-ins/${late}`, await signInToken(user))).status).toBe(204);
    expect((await remove(relay, `${user}/sign-ins/${a}`, await signInToken(user))).status).toBe(204);
    expect(accountRows(relay, user)).toEqual({ account: 1, signIns: [a, b, late].sort() });

    const reversed = newId();
    const sid = newId();
    expect((await remove(relay, reversed, await accountToken(reversed))).status).toBe(204);
    expect((await remove(relay, `${reversed}/sign-ins/${sid}`, await signInToken(reversed))).status).toBe(204);
    expect(accountRows(relay, reversed)).toEqual({ account: 1, signIns: [sid] });
  }, 30_000);

  test("refused, and nothing kept: no token, a person's token, another route's scope, another user, expired, issued ahead, another issuer, another key", async () => {
    const victim = newId();
    const other = newId();
    const sid = newId();
    const now = nowSeconds();
    const impostor = await makeKey(current.kid);
    const cases: [string, string, string | null, number][] = [
      ["no token", victim, null, 401],
      ["not a token", victim, "not.a.token", 401],
      ["a person's token", victim, await signToken(current, personClaims(jwks.origin, victim, sid)), 401],
      ["a person's token, sign-in route", `${victim}/sign-ins/${sid}`, await signToken(current, personClaims(jwks.origin, victim, sid)), 401],
      ["the sign-in scope on the account route", victim, await signInToken(victim), 403],
      ["the account scope on the sign-in route", `${victim}/sign-ins/${sid}`, await accountToken(victim), 403],
      ["account:reset", victim, await signToken(current, serviceClaims(jwks.origin, victim, "account:reset")), 403],
      ["another user's token", victim, await accountToken(other), 403],
      ["another user's token, sign-in route", `${victim}/sign-ins/${sid}`, await signInToken(other), 403],
      ["expired", victim, await accountToken(victim, current, { iat: now - 1000, exp: now - 700 }), 401],
      ["issued ahead", victim, await accountToken(victim, current, { iat: now + 600, exp: now + 900 }), 401],
      ["another issuer", victim, await signToken(current, serviceClaims("https://elsewhere.example", victim, "account:delete")), 401],
      ["another key under a listed kid", victim, await accountToken(victim, impostor), 401],
    ];
    for (const [name, path, token, status] of cases) {
      const answer = await remove(relay, path, token);
      expect({ name, status: answer.status }).toEqual({ name, status });
    }
    expect(accountRows(relay, victim)).toBeNull();
    expect(accountRows(relay, other)).toBeNull();
    expect(jwks.hits()).toBe(1);
  }, 60_000);

  test("only the two DELETE routes exist; other methods and shapes are 404", async () => {
    const user = newId();
    const token = await accountToken(user);
    for (const [method, path] of [
      ["GET", `/v1/accounts/${user}`],
      ["POST", `/v1/accounts/${user}`],
      ["DELETE", "/v1/accounts"],
      ["DELETE", `/v1/accounts/${user}/devices/${newId()}`],
      ["DELETE", `/v1/accounts/${user}/sign-ins/${newId()}/more`],
    ] as const) {
      const answer = await fetch(`${relay.url}${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
      expect({ method, path, status: answer.status }).toEqual({ method, path, status: 404 });
    }
    expect(accountRows(relay, user)).toBeNull();
  }, 30_000);

  test("a minute after the last read, an unknown kid reads the keys again, once; held keys answer while the JWKS is down", async () => {
    await sleep(Math.max(0, firstRead + JWKS_REFETCH_MS + 1_000 - Date.now()));
    const user = newId();
    expect((await remove(relay, user, await accountToken(user, next))).status).toBe(204);
    expect(jwks.hits()).toBe(2);
    jwks.serve([previous, current, next, later]);
    expect((await remove(relay, user, await accountToken(user, later))).status).toBe(401);
    expect(jwks.hits()).toBe(2);
    jwks.fail({ status: 500 });
    expect((await remove(relay, user, await accountToken(user, next))).status).toBe(204);
    expect(jwks.hits()).toBe(2);
  }, 120_000);
});

describe("keys that cannot be read, under wrangler dev", () => {
  let relay: Relay;
  let jwks: JwksServer;
  let elsewhere: JwksServer;
  let attacker: TestKey;

  beforeAll(async () => {
    attacker = await makeKey("key-attacker");
    elsewhere = jwksServer([attacker]);
    jwks = jwksServer([]);
    jwks.fail({ status: 302, location: `${elsewhere.origin}/.well-known/jwks.json` });
    relay = await startRelay("accounts-unread", { SIGN_IN_ORIGIN: jwks.origin });
  }, 90_000);

  afterAll(async () => {
    await relay?.stop();
    jwks?.stop();
    elsewhere?.stop();
  });

  test("a redirect is not followed: 503, nothing accepted or kept, and many callers cause one read", async () => {
    const user = newId();
    const token = await signToken(attacker, serviceClaims(jwks.origin, user, "account:delete"));
    expect((await remove(relay, user, token)).status).toBe(503);
    expect(elsewhere.hits()).toBe(0);
    expect(jwks.hits()).toBe(1);
    const herd = await Promise.all(Array.from({ length: 10 }, async () => (await remove(relay, user, token)).status));
    expect(herd).toEqual(Array.from({ length: 10 }, () => 503));
    expect(jwks.hits()).toBe(1);
    expect(elsewhere.hits()).toBe(0);
    expect(accountRows(relay, user)).toBeNull();
  }, 30_000);
});
