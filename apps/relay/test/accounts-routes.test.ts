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
import { helloOf, readMailbox, sha256, sleep, startRelay, type Json, type Relay } from "./wrangler-relay";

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

  test("the keys are read once; the previous and the current key both sign; a key added inside the minute is not read yet: try again (503)", async () => {
    const user = newId();
    expect((await remove(relay, user, await accountToken(user, previous))).status).toBe(204);
    firstRead = Date.now();
    expect(jwks.hits()).toBe(1);
    expect((await remove(relay, user, await accountToken(user, current))).status).toBe(204);
    jwks.serve([previous, current, next]);
    expect((await remove(relay, user, await accountToken(user, next))).status).toBe(503);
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
    expect((await remove(relay, user, await accountToken(user, later))).status).toBe(503);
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

describe("tying mailboxes and phones to an account, under wrangler dev", () => {
  let relay: Relay;
  let jwks: JwksServer;
  let key: TestKey;
  const ada = newId();
  const bob = newId();
  const adaComputer = newId();
  const adaPhone = newId();

  const person = (user: string, sid: string) => signToken(key, personClaims(jwks.origin, user, sid));
  const service = (user: string, scope: string) => signToken(key, serviceClaims(jwks.origin, user, scope));
  const account = (token: string | null): Record<string, string> => (token === null ? {} : { "X-Plannotator-Account": token });
  const create = (secret: string, token: string | null = null) =>
    fetch(`${relay.url}/v1/mailboxes`, { method: "POST", headers: account(token), body: JSON.stringify({ secret_sha256: sha256(secret) }) });
  const claim = (mailbox: string, secret: string, token: string | null) =>
    fetch(`${relay.url}/v1/mailboxes/${mailbox}/claim`, { method: "POST", headers: { Authorization: `Bearer ${secret}`, ...account(token) } });
  const register = (mailbox: string, secret: string, device: string, token: string | null = null) =>
    fetch(`${relay.url}/v1/mailboxes/${mailbox}/devices/${device}`, { method: "PUT", headers: { Authorization: `Bearer ${secret}`, ...account(token) }, body: JSON.stringify({ secret_sha256: sha256(`${device}-secret`), cursor: 0 }) });
  const items = (mailbox: string, device: string, token: string | null = null) =>
    fetch(`${relay.url}/v1/mailboxes/${mailbox}/devices/${device}/items`, { headers: { Authorization: `Bearer ${device}-secret`, ...account(token) } });
  const tieOf = (row: Json | null) => (row ? { sub: row.account_sub ?? null, sid: row.account_sid ?? null } : null);
  const made = async (answer: Response) => {
    expect(answer.status).toBe(201);
    return ((await answer.json()) as Json).mailbox_id as string;
  };

  beforeAll(async () => {
    key = await makeKey("key-ties");
    jwks = jwksServer([key]);
    relay = await startRelay("account-ties", { SIGN_IN_ORIGIN: jwks.origin });
  }, 90_000);

  afterAll(async () => {
    await relay?.stop();
    jwks?.stop();
  });

  test("without the header everything is as before: untied, never read for, never touched by a removal", async () => {
    const mailbox = await made(await create("free-secret"));
    expect((await register(mailbox, "free-secret", "dev_free")).status).toBe(200);
    // A header on a call that does not tie is not even read.
    expect((await items(mailbox, "dev_free", "not-a-token")).status).toBe(200);
    expect(jwks.hits()).toBe(0);
    const stored = readMailbox(relay, mailbox);
    expect(tieOf(stored.mailbox)).toEqual({ sub: null, sid: null });
    expect(stored.devices.map(tieOf)).toEqual([{ sub: null, sid: null }]);
    const stranger = newId();
    expect((await remove(relay, stranger, await service(stranger, "account:delete"))).status).toBe(204);
    expect(readMailbox(relay, mailbox).devices.map((d) => d.id)).toEqual(["dev_free"]);
    const hello = await helloOf(relay.url, mailbox, "free-secret");
    expect(hello.devices.map((d: Json) => d.device_id)).toEqual(["dev_free"]);
    expect("removed" in hello).toBe(false);
    // The Inbox's own delete is not remembered: the same id registers again.
    expect((await fetch(`${relay.url}/v1/mailboxes/${mailbox}/devices/dev_free`, { method: "DELETE", headers: { Authorization: "Bearer free-secret" } })).status).toBe(204);
    expect((await register(mailbox, "free-secret", "dev_free")).status).toBe(200);
    expect("removed" in (await helloOf(relay.url, mailbox, "free-secret"))).toBe(false);
  }, 60_000);

  test("create tied, claim (204, 204 again with a new sign-in, 409 for another account), and the device rules", async () => {
    const someone = newId();
    const tied = await made(await create("ada-secret", await person(someone, adaComputer)));
    expect(tieOf(readMailbox(relay, tied).mailbox)).toEqual({ sub: someone, sid: adaComputer });
    const later = newId();
    expect((await claim(tied, "ada-secret", await person(someone, later))).status).toBe(204);
    expect((await claim(tied, "ada-secret", await person(someone, later))).status).toBe(204);
    expect(tieOf(readMailbox(relay, tied).mailbox)).toEqual({ sub: someone, sid: later });
    expect((await claim(tied, "ada-secret", await person(bob, newId()))).status).toBe(409);
    expect((await claim(tied, "wrong-secret", await person(someone, later))).status).toBe(401);
    expect((await claim(tied, "ada-secret", null)).status).toBe(401);
    expect((await claim(tied, "ada-secret", "not-a-token")).status).toBe(401);

    expect((await register(tied, "ada-secret", "dev_none")).status).toBe(401);
    expect((await register(tied, "ada-secret", "dev_bob", await person(bob, newId()))).status).toBe(403);
    const phone = newId();
    expect((await register(tied, "ada-secret", "dev_phone", await person(someone, phone))).status).toBe(200);
    expect(readMailbox(relay, tied).devices.map((d) => [d.id, d.account_sid])).toEqual([["dev_phone", phone]]);

    // An untied mailbox: claimed later, the same id. A device with no tie does not block the claim.
    const free = await made(await create("later-secret"));
    expect((await register(free, "later-secret", "dev_plain")).status).toBe(200);
    expect((await claim(free, "later-secret", await person(someone, newId()))).status).toBe(204);
    expect(tieOf(readMailbox(relay, free).mailbox)?.sub).toBe(someone);

    // A phone may be tied in a mailbox that stays untied; then another account's claim is a 409, and nothing changes.
    const shared = await made(await create("shared-secret"));
    expect((await register(shared, "shared-secret", "dev_early", await person(bob, newId()))).status).toBe(200);
    expect((await claim(shared, "shared-secret", await person(someone, newId()))).status).toBe(409);
    const stored = readMailbox(relay, shared);
    expect(tieOf(stored.mailbox)).toEqual({ sub: null, sid: null });
    expect(stored.devices.map((d) => [d.id, d.account_sub])).toEqual([["dev_early", bob]]);
    // The same account's claim goes through.
    expect((await claim(shared, "shared-secret", await person(bob, newId()))).status).toBe(204);
  }, 60_000);

  test("removals: a phone's sign-in drops that phone; the computer's unties and drops its phones; the account's refuses its tokens; the mailbox keeps working", async () => {
    const mailbox = await made(await create("computer-secret", await person(ada, adaComputer)));
    expect((await register(mailbox, "computer-secret", "dev_phone", await person(ada, adaPhone))).status).toBe(200);
    expect((await register(mailbox, "computer-secret", "dev_tablet", await person(ada, newId()))).status).toBe(200);

    const phoneOut = await service(ada, "device:remove");
    for (let i = 0; i < 2; i++) expect((await remove(relay, `${ada}/sign-ins/${adaPhone}`, phoneOut)).status).toBe(204);
    expect(readMailbox(relay, mailbox).devices.map((d) => d.id)).toEqual(["dev_tablet"]);
    expect((await items(mailbox, "dev_phone")).status).toBe(401);
    // A dropped device stays dropped: 409 device_removed with a token or without; a wrong mailbox secret is still a 401.
    const again = await register(mailbox, "computer-secret", "dev_phone", await person(ada, adaPhone));
    expect(again.status).toBe(409);
    expect(((await again.json()) as Json).code).toBe("device_removed");
    expect((await register(mailbox, "computer-secret", "dev_phone")).status).toBe(409);
    expect((await register(mailbox, "wrong-secret", "dev_phone")).status).toBe(401);
    expect((await helloOf(relay.url, mailbox, "computer-secret")).removed).toEqual(["dev_phone"]);

    expect((await remove(relay, `${ada}/sign-ins/${adaComputer}`, await service(ada, "device:remove"))).status).toBe(204);
    const after = readMailbox(relay, mailbox);
    expect(tieOf(after.mailbox)).toEqual({ sub: null, sid: null });
    expect(after.devices).toEqual([]);
    const untied = await helloOf(relay.url, mailbox, "computer-secret");
    expect(untied.devices).toEqual([]);
    expect(untied.removed).toEqual(["dev_phone", "dev_tablet"]);
    // Untied now, and still refused.
    expect((await register(mailbox, "computer-secret", "dev_tablet")).status).toBe(409);
    expect((await register(mailbox, "computer-secret", "dev_free")).status).toBe(200);

    expect((await claim(mailbox, "computer-secret", await person(ada, newId()))).status).toBe(204);
    expect((await remove(relay, ada, await service(ada, "account:delete"))).status).toBe(204);
    expect((await remove(relay, ada, await service(ada, "account:delete"))).status).toBe(204);
    expect(tieOf(readMailbox(relay, mailbox).mailbox)).toEqual({ sub: null, sid: null });
    expect(readMailbox(relay, mailbox).devices).toEqual([]);
    expect((await create("again-secret", await person(ada, newId()))).status).toBe(401);
    expect((await claim(mailbox, "computer-secret", await person(ada, newId()))).status).toBe(401);
    expect((await register(mailbox, "computer-secret", "dev_after")).status).toBe(200);
    expect((await register(mailbox, "computer-secret", "dev_free")).status).toBe(409);
    expect((await helloOf(relay.url, mailbox, "computer-secret")).removed).toEqual(["dev_free", "dev_phone", "dev_tablet"]);
    expect(accountRows(relay, ada)?.account).toBe(1);
  }, 60_000);

  test("with the sign-in service unreachable, a tied mailbox and its phone carry on", async () => {
    const someone = newId();
    const mailbox = await made(await create("down-secret", await person(someone, newId())));
    expect((await register(mailbox, "down-secret", "dev_phone", await person(someone, newId()))).status).toBe(200);
    jwks.fail({ status: 500 });
    const hits = jwks.hits();
    expect((await helloOf(relay.url, mailbox, "down-secret")).devices.map((d: Json) => d.device_id)).toEqual(["dev_phone"]);
    expect((await items(mailbox, "dev_phone")).status).toBe(200);
    const pushed = await fetch(`${relay.url}/v1/mailboxes/${mailbox}/push`, {
      method: "POST",
      headers: { Authorization: "Bearer down-secret" },
      body: JSON.stringify({ device_id: "dev_phone", collapse_id: "c", ciphertext: "sealed" }),
    });
    expect(((await pushed.json()) as Json).reason).toBe("no_push_token");
    expect(jwks.hits()).toBe(hits);
    jwks.fail(null);
  }, 60_000);
});
