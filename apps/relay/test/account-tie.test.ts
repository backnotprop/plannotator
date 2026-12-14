/**
 * Tying a mailbox to the signed-in account, through the Worker under
 * `wrangler dev`, with a stand-in account service on loopback publishing its
 * JWKS (test/stand-in-account.ts) and the relay trusting only it
 * (ACCOUNT_ORIGIN). A mailbox made without a pass works exactly as before.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { jwksServer, makeKey, passClaims, signToken, type JwksServer, type TestKey } from "./stand-in-account";
import { helloOf, readMailbox, sha256, startRelay, storageBytes, holds, type Json, type Relay } from "./wrangler-relay";

const ADA = { sub: "usr_256d7ab6ceb742339ef93d05c65baabb", sid: "67e32744-0835-41a8-8e0e-6e97dbe05b76" };
const BOB = { sub: "usr_7e3d0a9c1b2f4e6a8c4d5a6b7c8d9e0f", sid: "2a4c6e8f-0b1d-4f3a-9c5e-7d9f1b3d5f46" };
const PHONE = "dev_01K7TIEPHONE000000000000000";
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

/** Every Account object's index rows, read from the persisted storage. */
function accountIndex(relay: Relay): Json[] {
  const dir = join(relay.persist, "v3", "do", "plannotator-relay-Account");
  if (!existsSync(dir)) return [];
  const rows: Json[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite")) {
    const db = new Database(join(dir, file), { readonly: true });
    try {
      const made = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ties'").get();
      if (made) rows.push(...(db.query("SELECT mailbox, sid FROM ties").all() as Json[]));
    } finally {
      db.close();
    }
  }
  return rows;
}

describe("a mailbox tied to an account, under wrangler dev", () => {
  let relay: Relay;
  let service: JwksServer;
  let key: TestKey;
  let rogue: TestKey;
  const passes: string[] = [];

  const pass = async (who: { sub: string; sid: string }, claims: Record<string, unknown> = {}, signer = key) => {
    const token = await signToken(signer, { ...passClaims(service.origin, who.sub, who.sid), ...claims });
    passes.push(token);
    return token;
  };
  const make = (secret: string, token?: string) =>
    fetch(`${relay.url}/v1/mailboxes`, { method: "POST", headers: token === undefined ? {} : { "X-Plannotator-Account": token }, body: JSON.stringify({ secret_sha256: sha256(secret) }) });
  const claim = (id: string, secret: string, token: string | null, method = "POST") =>
    fetch(`${relay.url}/v1/mailboxes/${id}/claim`, { method, headers: { Authorization: `Bearer ${secret}`, ...(token === null ? {} : { "X-Plannotator-Account": token }) } });
  const made = async (secret: string, token?: string) => {
    const answer = await make(secret, token);
    expect(answer.status).toBe(201);
    return ((await answer.json()) as Json).mailbox_id as string;
  };
  const tieOf = (id: string) => {
    const row = readMailbox(relay, id).mailbox;
    return row && { sub: row.account_sub, sid: row.account_sid };
  };

  beforeAll(async () => {
    key = await makeKey("k1");
    rogue = await makeKey("k1");
    service = jwksServer([key]);
    relay = await startRelay("account-tie", { ACCOUNT_ORIGIN: service.origin });
  });
  afterAll(async () => {
    await relay?.stop();
    service?.stop();
  });

  // First: no pass seen yet, so the keys are read for this one, and a kid they lack is refused for good.
  test("an unknown kid on the first pass the relay sees: the keys are read for it, 401 pass_invalid", async () => {
    const unknown = await make(random(), await signToken(rogue, passClaims(service.origin, ADA.sub, ADA.sid), { alg: "EdDSA", kid: "k9" }));
    expect(unknown.status).toBe(401);
    expect(((await unknown.json()) as Json).code).toBe("pass_invalid");
    expect(service.hits()).toBe(1);
  });

  test("made with a pass: tied in the mailbox and listed in the account's index", async () => {
    const id = await made(random(), await pass(ADA));
    expect(tieOf(id)).toEqual(ADA);
    expect(accountIndex(relay)).toContainEqual({ mailbox: id, sid: ADA.sid });
  });

  test("made without a pass: untied, and pairs, reads and says hello as before", async () => {
    const secret = random();
    const id = await made(secret);
    expect(tieOf(id)).toEqual({ sub: null, sid: null });
    const phone = random();
    const put = await fetch(`${relay.url}/v1/mailboxes/${id}/devices/${PHONE}`, { method: "PUT", headers: { Authorization: `Bearer ${secret}` }, body: JSON.stringify({ secret_sha256: sha256(phone), cursor: 0 }) });
    expect(put.status).toBe(200);
    const items = await fetch(`${relay.url}/v1/mailboxes/${id}/devices/${PHONE}/items?after=0`, { headers: { Authorization: `Bearer ${phone}` } });
    expect(items.status).toBe(200);
    expect((await helloOf(relay.url, id, secret)).devices).toEqual([expect.objectContaining({ device_id: PHONE })]);
  });

  test("a pass that fails any check makes no mailbox: wrong iss, wrong aud, a door-style token, an at+jwt access token, expired, a bad signature, alg none", async () => {
    const now = Math.floor(Date.now() / 1000);
    const bad = [
      await pass(ADA, { iss: "https://app.plannotator.ai" }),
      await pass(ADA, { aud: "plannotator" }),
      await pass(ADA, { aud: "https://relay.plannotator.ai", scope: "inbox.door", sid: undefined }),
      await signToken(key, passClaims(service.origin, ADA.sub, ADA.sid), { alg: "EdDSA", kid: "k1", typ: "at+jwt" }),
      await pass(ADA, { iat: now - 1000, exp: now - 100 }),
      await pass(ADA, {}, rogue),
      (await signToken(key, passClaims(service.origin, ADA.sub, ADA.sid), { alg: "none", kid: "k1" })).replace(/\.[^.]+$/, "."),
    ];
    for (const token of bad) {
      const answer = await make(random(), token);
      expect(answer.status).toBe(401);
      expect(((await answer.json()) as Json).code).toBe("pass_invalid");
    }
  });

  test("a claim checks the mailbox secret before the pass: no pass is read, and no key fetched, for a wrong secret or an unknown mailbox", async () => {
    const id = await made(random());
    const before = service.hits();
    const unknownKid = await signToken(rogue, passClaims(service.origin, ADA.sub, ADA.sid), { alg: "EdDSA", kid: "k8" });
    const wrong = await claim(id, random(), unknownKid);
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as Json).code).toBe("unauthorized");
    const missing = await claim("mbx_AAAAAAAAAAAAAAAAAAAAAA", random(), unknownKid);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as Json).code).toBe("mailbox_not_found");
    expect(service.hits()).toBe(before);
  });

  test("claim ties a mailbox made before; the same account again is 204; another account is 409 and changes nothing; untie frees it", async () => {
    const secret = random();
    const id = await made(secret);
    expect((await claim(id, secret, null)).status).toBe(401);
    expect((await claim(id, random(), await pass(ADA))).status).toBe(401);
    expect((await claim(id, secret, await pass(ADA))).status).toBe(204);
    expect(tieOf(id)).toEqual(ADA);
    const later = { sub: ADA.sub, sid: "5e8c1a3d-7b9f-4d2e-a6c4-8b0d2f4a6c35" };
    expect((await claim(id, secret, await pass(later))).status).toBe(204);
    expect(tieOf(id)).toEqual(later);
    const conflict = await claim(id, secret, await pass(BOB));
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as Json).code).toBe("account_conflict");
    expect(tieOf(id)).toEqual(later);
    expect(accountIndex(relay)).toContainEqual({ mailbox: id, sid: later.sid });

    expect((await claim(id, random(), null, "DELETE")).status).toBe(401);
    expect((await claim(id, secret, null, "DELETE")).status).toBe(204);
    expect((await claim(id, secret, null, "DELETE")).status).toBe(204);
    expect(tieOf(id)).toEqual({ sub: null, sid: null });
    expect(accountIndex(relay).some((row) => row.mailbox === id)).toBe(false);
    expect((await claim(id, secret, await pass(BOB))).status).toBe(204);
    expect(tieOf(id)).toEqual(BOB);
  });

  test("the relay keeps no pass and logs no pass and no account id", async () => {
    const stored = storageBytes(relay);
    const log = relay.log();
    for (const token of passes) {
      expect(holds(stored, token)).toBe(false);
      expect(log.includes(token)).toBe(false);
      expect(log.includes(token.split(".")[1]!)).toBe(false);
    }
    for (const who of [ADA, BOB]) expect(log.includes(who.sub)).toBe(false);
    expect(log).toMatch(/relay: tie mbx_\S+ account [0-9a-f]{12}/);
  });
});

describe("a relay with no account service configured, under wrangler dev", () => {
  let relay: Relay;
  let key: TestKey;
  // Not an origin (never empty, which would fall back to wrangler.toml's production value): no key is ever fetched.
  beforeAll(async () => {
    key = await makeKey("k1");
    relay = await startRelay("account-unset", { ACCOUNT_ORIGIN: "not-configured" });
  });
  afterAll(async () => {
    await relay?.stop();
  });

  test("a pass answers 503 accounts_unavailable on create and claim; without one, a mailbox is made as before", async () => {
    const token = await signToken(key, passClaims("https://app.plannotator.ai", ADA.sub, ADA.sid));
    const secret = random();
    const create = (pass?: string) =>
      fetch(`${relay.url}/v1/mailboxes`, { method: "POST", headers: pass ? { "X-Plannotator-Account": pass } : {}, body: JSON.stringify({ secret_sha256: sha256(secret) }) });
    const refused = await create(token);
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as Json).code).toBe("accounts_unavailable");
    const made = await create();
    expect(made.status).toBe(201);
    const id = ((await made.json()) as Json).mailbox_id as string;
    const claim = await fetch(`${relay.url}/v1/mailboxes/${id}/claim`, { method: "POST", headers: { Authorization: `Bearer ${secret}`, "X-Plannotator-Account": token } });
    expect(claim.status).toBe(503);
    expect(((await claim.json()) as Json).code).toBe("accounts_unavailable");
  });
});
