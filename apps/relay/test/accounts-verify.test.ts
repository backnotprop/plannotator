/**
 * The sign-in service's tokens, keys and removals, without wrangler: every
 * check in src/accounts/, with keys made for the run and a clock the test
 * moves. test/accounts-routes.test.ts proves the same routes under
 * `wrangler dev`.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  base64urlDecode,
  base64urlEncode,
  JWKS_FRESH_MS,
  JWKS_MAX_BYTES,
  JWKS_REFETCH_MS,
  JWKS_STALE_MAX_MS,
  KeySet,
  readJwks,
  signInOrigin,
  usableKeys,
  type Fetcher,
  type Keys,
} from "../src/accounts/keys";
import { REMOVED_ACCOUNT_KEEP_MS, REMOVED_SIGN_IN_KEEP_MS, RemovalLedger, type SqlLike } from "../src/accounts/ledger";
import { accountRoute, type AccountRouteDeps } from "../src/accounts/routes";
import { CLOCK_SKEW_SECONDS, PERSON_AUDIENCE, SERVICE_AUDIENCE, same, verifyPersonToken, verifyServiceToken, type Checking } from "../src/accounts/token";
import { makeKey, personClaims, serviceClaims, signToken, type TestKey } from "./stand-in-sign-in";

const ORIGIN = "https://sign-in.example";
const USER = "0b6f3c1e-8d2a-4c55-9a51-2f0f6f5d8e11";
const OTHER_USER = "7e3d0a9c-1b2f-4e6a-8c4d-5a6b7c8d9e0f";
const SID = "c4a2e6f1-3b5d-4f7a-9e1c-2d4b6a8c0e13";
const NOW = 1_800_000_000;

let current: TestKey;
let previous: TestKey;
let stranger: TestKey;
let keys: Keys;

beforeAll(async () => {
  current = await makeKey("key-current");
  previous = await makeKey("key-previous");
  stranger = await makeKey("key-current");
  const held = (await usableKeys({ keys: [current.jwk, previous.jwk] }))!;
  keys = { key: async (kid) => (held.has(kid) ? { key: held.get(kid)! } : { missing: "unknown_kid" }) };
});

const at = (now = NOW): Checking => ({ origin: ORIGIN, keys, now });
const service = (over: Record<string, unknown> = {}) => ({ ...serviceClaims(ORIGIN, USER, "account:delete", NOW - 10), ...over });
const person = (over: Record<string, unknown> = {}) => ({ ...personClaims(ORIGIN, USER, SID, NOW - 10), ...over });
const enc = (value: unknown) => base64urlEncode(new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)));
const wantAccount = { user: USER, scope: "account:delete" as const };

describe("a service token", () => {
  test("signed by the current or the previous key, as the contract writes it, is accepted", async () => {
    expect(await verifyServiceToken(await signToken(current, service()), at(), wantAccount)).toEqual({ ok: true });
    expect(await verifyServiceToken(await signToken(previous, service()), at(), wantAccount)).toEqual({ ok: true });
    expect(await verifyServiceToken(await signToken(current, service({ scope: "device:remove" })), at(), { user: USER, scope: "device:remove" })).toEqual({ ok: true });
    expect(await verifyServiceToken(await signToken(current, service(), { alg: "EdDSA", kid: current.kid, typ: "JWT" }), at(), wantAccount)).toEqual({ ok: true });
  });

  test("the clock may differ by up to 60 seconds either way, and no more", async () => {
    const ok = async (claims: Record<string, unknown>) => (await verifyServiceToken(await signToken(current, claims), at(), wantAccount)).ok;
    // Expired, but less than the allowance ago.
    expect(await ok(service({ iat: NOW - 359, exp: NOW - CLOCK_SKEW_SECONDS + 1 }))).toBe(true);
    expect(await ok(service({ iat: NOW - 360, exp: NOW - CLOCK_SKEW_SECONDS }))).toBe(false);
    // Issued ahead of the relay's clock.
    expect(await ok(service({ iat: NOW + CLOCK_SKEW_SECONDS, exp: NOW + CLOCK_SKEW_SECONDS + 300 }))).toBe(true);
    expect(await ok(service({ iat: NOW + CLOCK_SKEW_SECONDS + 1, exp: NOW + CLOCK_SKEW_SECONDS + 301 }))).toBe(false);
    expect(await ok(service({ nbf: NOW + CLOCK_SKEW_SECONDS }))).toBe(true);
    expect(await ok(service({ nbf: NOW + CLOCK_SKEW_SECONDS + 1 }))).toBe(false);
  });

  test("every doubt about the token itself is a 401, never a 403", async () => {
    const good = await signToken(current, service());
    const [h, p, s] = good.split(".") as [string, string, string];
    const flip = (text: string) => text.slice(0, -2) + (text.at(-2) === "A" ? "B" : "A") + text.at(-1);
    const header = (over: Record<string, unknown>) => signToken(current, service(), { alg: "EdDSA", kid: current.kid, ...over });
    const claims = (over: Record<string, unknown>) => signToken(current, service(over));
    const without = (name: string) => {
      const c = service();
      delete c[name];
      return signToken(current, c);
    };
    const cases: Record<string, string | Promise<string>> = {
      empty: "",
      "one part": h,
      "two parts": `${h}.${p}`,
      "four parts": `${good}.${s}`,
      "padded part": `${h}=.${p}.${s}`,
      "a character outside base64url": `${h}.${p}.+${s.slice(1)}`,
      "header not JSON": `${enc("not json")}.${p}.${s}`,
      "header an array": `${enc([1])}.${p}.${s}`,
      "alg none, no signature": `${enc({ alg: "none", kid: current.kid })}.${p}.`,
      "alg HS256": header({ alg: "HS256" }),
      "alg ES256": header({ alg: "ES256" }),
      "alg lower case": header({ alg: "eddsa" }),
      "alg as a list": header({ alg: ["EdDSA"] }),
      "no alg": signToken(current, service(), { kid: current.kid }),
      "no kid": signToken(current, service(), { alg: "EdDSA" }),
      "kid a number": header({ kid: 7 }),
      "kid empty": header({ kid: "" }),
      "kid too long": header({ kid: "k".repeat(257) }),
      "crit header": header({ crit: ["b64"], b64: false }),
      "kid the JWKS does not hold": header({ kid: "key-unknown" }),
      "signature changed": `${h}.${p}.${flip(s)}`,
      "signature cut short": `${h}.${p}.${s.slice(0, -4)}`,
      "signature empty": `${h}.${p}.`,
      "claims changed after signing": `${h}.${enc(service({ sub: OTHER_USER }))}.${s}`,
      "header changed after signing": `${enc({ alg: "EdDSA", kid: previous.kid })}.${p}.${s}`,
      "signed by another key under the same kid": signToken(stranger, service()),
      "claims not JSON": (async () => {
        const head = enc({ alg: "EdDSA", kid: current.kid });
        const body = enc("[not json");
        const sig = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, current.privateKey, new TextEncoder().encode(`${head}.${body}`)));
        return `${head}.${body}.${base64urlEncode(sig)}`;
      })(),
      "too long": claims({ pad: "x".repeat(4096) }),
      "iss another origin": claims({ iss: "https://elsewhere.example" }),
      "iss with a trailing slash": claims({ iss: `${ORIGIN}/` }),
      "iss over http": claims({ iss: ORIGIN.replace("https:", "http:") }),
      "iss in capitals": claims({ iss: ORIGIN.toUpperCase() }),
      "no iss": without("iss"),
      "aud the person's": claims({ aud: PERSON_AUDIENCE }),
      "aud as a list": claims({ aud: [SERVICE_AUDIENCE] }),
      "aud listing both": claims({ aud: [SERVICE_AUDIENCE, PERSON_AUDIENCE] }),
      "aud with a space": claims({ aud: `${SERVICE_AUDIENCE} ` }),
      "no aud": without("aud"),
      "no exp": without("exp"),
      "exp as text": claims({ exp: String(NOW + 290) }),
      "expired": claims({ iat: NOW - 1000, exp: NOW - 700 }),
      "no iat": without("iat"),
      "issued in the future": claims({ iat: NOW + 600, exp: NOW + 900 }),
      "nbf in the future": claims({ nbf: NOW + 600 }),
      "nbf as text": claims({ nbf: "soon" }),
      "lives longer than 5 minutes": claims({ iat: NOW - 10, exp: NOW - 10 + 301 }),
      "exp at iat": claims({ iat: NOW - 10, exp: NOW - 10 }),
      "exp before iat": claims({ iat: NOW, exp: NOW - 5 }),
      "no sub": without("sub"),
      "sub a number": claims({ sub: 5 }),
      "sub empty": claims({ sub: "" }),
      "sub with a slash": claims({ sub: `${USER}/x` }),
      "no jti": without("jti"),
      "jti empty": claims({ jti: "" }),
      "jti too long": claims({ jti: "j".repeat(257) }),
      "no scope": without("scope"),
      "scope a list": claims({ scope: ["account:delete"] }),
      // Wrong for the route too, but an unauthenticated token never earns a 403.
      "bad signature and another user": `${h}.${enc(service({ sub: OTHER_USER, scope: "device:remove" }))}.${s}`,
      "expired and the wrong scope": claims({ iat: NOW - 1000, exp: NOW - 700, scope: "device:remove" }),
    };
    const statuses: Record<string, number> = {};
    for (const [name, token] of Object.entries(cases)) {
      const verdict = await verifyServiceToken(await token, at(), wantAccount);
      statuses[name] = verdict.ok ? 204 : verdict.status;
    }
    expect(statuses).toEqual(Object.fromEntries(Object.keys(cases).map((name) => [name, 401])));
  });

  test("a good token for another user or another route is a 403", async () => {
    const cases: Record<string, Record<string, unknown>> = {
      "another user": service({ sub: OTHER_USER }),
      "the user in other letters": service({ sub: USER.toUpperCase() }),
      "the sign-in route's scope": service({ scope: "device:remove" }),
      "account:reset": service({ scope: "account:reset" }),
      "two scopes": service({ scope: "account:delete device:remove" }),
    };
    for (const [name, claims] of Object.entries(cases)) {
      const verdict = await verifyServiceToken(await signToken(current, claims), at(), wantAccount);
      expect({ name, status: verdict.ok ? 204 : verdict.status }).toEqual({ name, status: 403 });
    }
    const signIn = await verifyServiceToken(await signToken(current, service()), at(), { user: USER, scope: "device:remove" });
    expect(signIn.ok ? 204 : signIn.status).toBe(403);
  });

  test("a person's token is never a service token, nor the reverse", async () => {
    const asService = await verifyServiceToken(await signToken(current, person({ scope: "account:delete" })), at(), wantAccount);
    expect(asService.ok ? 204 : asService.status).toBe(401);
    const asPerson = await verifyPersonToken(await signToken(current, service({ sid: SID })), at());
    expect(asPerson.ok ? 200 : asPerson.status).toBe(401);
  });

  test("keys that cannot be read are a 503: try again later, never accepted", async () => {
    const down: Keys = { key: async () => ({ missing: "unavailable" }) };
    const verdict = await verifyServiceToken(await signToken(current, service()), { origin: ORIGIN, keys: down, now: NOW }, wantAccount);
    expect(verdict).toMatchObject({ ok: false, status: 503 });
  });
});

describe("a person's token", () => {
  test("names its user and sign-in; lives 15 minutes at most; needs its sid", async () => {
    expect(await verifyPersonToken(await signToken(current, person()), at())).toEqual({ ok: true, user: USER, signIn: SID });
    expect(await verifyPersonToken(await signToken(previous, person()), at())).toEqual({ ok: true, user: USER, signIn: SID });
    const refused = async (claims: Record<string, unknown>) => {
      const verdict = await verifyPersonToken(await signToken(current, claims), at());
      return verdict.ok ? 200 : verdict.status;
    };
    const noSid = person();
    delete noSid.sid;
    expect(await refused(noSid)).toBe(401);
    expect(await refused(person({ sid: "" }))).toBe(401);
    expect(await refused(person({ sid: "a b" }))).toBe(401);
    expect(await refused(person({ iat: NOW - 10, exp: NOW - 10 + 901 }))).toBe(401);
    expect(await refused(person({ iat: NOW - 1000, exp: NOW - 100 }))).toBe(401);
    expect(await refused(person({ aud: SERVICE_AUDIENCE }))).toBe(401);
  });
});

describe("the JWKS", () => {
  const jwksAnswer = (list: TestKey[]) => () => Response.json({ keys: list.map((k) => k.jwk) });
  const reader = (answer: () => Response | Promise<Response>) => {
    let reads = 0;
    const fetcher: Fetcher = async () => {
      reads += 1;
      return answer();
    };
    return { fetcher, reads: () => reads };
  };

  test("is read once, then a held kid needs no read", async () => {
    const clock = { now: 1_000_000 };
    const source = reader(jwksAnswer([current, previous]));
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect("key" in (await set.key(current.kid))).toBe(true);
    expect("key" in (await set.key(previous.kid))).toBe(true);
    clock.now += JWKS_FRESH_MS - 1;
    expect("key" in (await set.key(current.kid))).toBe(true);
    expect(source.reads()).toBe(1);
  });

  test("an unknown kid reads it again at most once a minute, however many ask at once; unread, it is try-again, never refused", async () => {
    const clock = { now: 1_000_000 };
    let list = [current];
    const source = reader(() => jwksAnswer(list)());
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect("key" in (await set.key(current.kid))).toBe(true);
    list = [current, previous];
    clock.now += 1_000;
    // A new kid inside the minute: not read yet, so a 503 (try again), never a 401 for a key the service may have just added.
    expect(await set.key(previous.kid)).toEqual({ missing: "not_read" });
    expect(await verifyServiceToken(await signToken(previous, service()), { origin: ORIGIN, keys: set, now: NOW }, wantAccount)).toEqual({ ok: false, status: 503, reason: "kid_not_read" });
    const herd = await Promise.all(Array.from({ length: 20 }, (_, i) => set.key(`made-up-${i}`)));
    expect(herd.every((found) => "missing" in found && found.missing === "not_read")).toBe(true);
    expect(source.reads()).toBe(1);
    clock.now += JWKS_REFETCH_MS;
    const together = await Promise.all([set.key(previous.kid), set.key("made-up"), set.key(previous.kid)]);
    expect(source.reads()).toBe(2);
    expect("key" in together[0]!).toBe(true);
    // Asked while that read was under way: not read for it.
    expect(together[1]).toEqual({ missing: "not_read" });
    clock.now += JWKS_REFETCH_MS;
    // Read for it, and not there: refused.
    expect(await set.key("made-up")).toEqual({ missing: "unknown_kid" });
    expect(source.reads()).toBe(3);
  });

  test("an unknown kid when the read fails is try-again, while held keys still work", async () => {
    const clock = { now: 1_000_000 };
    let up = true;
    const source = reader(() => (up ? jwksAnswer([current])() : new Response("down", { status: 503 })));
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect("key" in (await set.key(current.kid))).toBe(true);
    up = false;
    clock.now += JWKS_REFETCH_MS;
    expect(await set.key(previous.kid)).toEqual({ missing: "not_read" });
    expect(source.reads()).toBe(2);
    expect("key" in (await set.key(current.kid))).toBe(true);
  });

  test("past 20 keys only the first 20 are read, and the set still replaces the held one", async () => {
    const clock = { now: 1_000_000 };
    const many = await Promise.all(Array.from({ length: 24 }, (_, i) => makeKey(`key-${i}`)));
    let list = [current, previous];
    const source = reader(() => jwksAnswer(list)());
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect("key" in (await set.key(previous.kid))).toBe(true);
    // The service withdraws `previous` and lists more than 20 keys: `previous` must stop working all the same.
    list = [current, ...many];
    clock.now += JWKS_FRESH_MS;
    expect("key" in (await set.key(current.kid))).toBe(true);
    expect(source.reads()).toBe(2);
    expect(await set.key(previous.kid)).toEqual({ missing: "not_read" });
    clock.now += JWKS_REFETCH_MS;
    expect(await set.key(previous.kid)).toEqual({ missing: "unknown_kid" });
    expect([...(await usableKeys({ keys: [current.jwk, ...many.map((k) => k.jwk)] }))!.keys()].sort()).toEqual([current.kid, ...many.slice(0, 19).map((k) => k.kid)].sort());
  });

  test("a body announced too large is cancelled, not left open", async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => void (cancelled = true) });
    const answer = new Response(body, { status: 200, headers: { "Content-Length": String(JWKS_MAX_BYTES + 1) } });
    expect(await readJwks(`${ORIGIN}/.well-known/jwks.json`, async () => answer)).toBeNull();
    expect(cancelled).toBe(true);
  });

  test("down before anything was read: unavailable, and no second read inside the minute", async () => {
    const clock = { now: 1_000_000 };
    let up = false;
    const source = reader(() => {
      if (!up) throw new Error("connection refused");
      return jwksAnswer([current])();
    });
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect(await set.key(current.kid)).toEqual({ missing: "unavailable" });
    up = true;
    clock.now += JWKS_REFETCH_MS - 1;
    expect(await set.key(current.kid)).toEqual({ missing: "unavailable" });
    expect(source.reads()).toBe(1);
    clock.now += 1;
    expect("key" in (await set.key(current.kid))).toBe(true);
  });

  test("down after a read: the held keys serve for an hour, then nothing is accepted", async () => {
    const clock = { now: 1_000_000 };
    let up = true;
    const source = reader(() => (up ? jwksAnswer([current])() : new Response("down", { status: 503 })));
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect("key" in (await set.key(current.kid))).toBe(true);
    up = false;
    clock.now += JWKS_FRESH_MS;
    expect("key" in (await set.key(current.kid))).toBe(true);
    expect(source.reads()).toBe(2);
    clock.now = 1_000_000 + JWKS_STALE_MAX_MS;
    expect(await set.key(current.kid)).toEqual({ missing: "unavailable" });
  });

  test("a key withdrawn from the JWKS stops working once the held set is read again", async () => {
    const clock = { now: 1_000_000 };
    let list = [current, previous];
    const source = reader(() => jwksAnswer(list)());
    const set = new KeySet(`${ORIGIN}/.well-known/jwks.json`, source.fetcher, () => clock.now);
    expect("key" in (await set.key(previous.kid))).toBe(true);
    list = [current];
    clock.now += JWKS_FRESH_MS;
    expect(await set.key(previous.kid)).toEqual({ missing: "unknown_kid" });
    expect("key" in (await set.key(current.kid))).toBe(true);
  });

  test("a read that is not a plain 200 JWKS keeps nothing from it", async () => {
    const url = `${ORIGIN}/.well-known/jwks.json`;
    const good = JSON.stringify({ keys: [current.jwk] });
    const once = (answer: Response): Fetcher => async () => answer;
    const streamed = (chunks: number) =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (chunks-- > 0) controller.enqueue(new TextEncoder().encode(" ".repeat(16 * 1024)));
            else controller.close();
          },
        }),
        { status: 200 },
      );
    expect(await readJwks(url, once(new Response(good, { status: 200 })))).not.toBeNull();
    for (const answer of [
      new Response(good, { status: 302, headers: { Location: "https://elsewhere.example/jwks.json" } }),
      new Response(good, { status: 304 }),
      new Response(good, { status: 500 }),
      new Response(good, { status: 201 }),
      new Response(`${good}${" ".repeat(JWKS_MAX_BYTES)}`, { status: 200 }),
      streamed(JWKS_MAX_BYTES / (16 * 1024) + 1),
      new Response("not json", { status: 200 }),
      new Response(JSON.stringify({ keys: {} }), { status: 200 }),
      new Response(JSON.stringify([current.jwk]), { status: 200 }),
      new Response(new Uint8Array([0x7b, 0xff, 0x7d]), { status: 200 }),
    ]) {
      expect(await readJwks(url, once(answer))).toBeNull();
    }
    // A kid listed more than once is not used, however long the list: a read that keeps no key.
    expect((await readJwks(url, once(new Response(JSON.stringify({ keys: Array.from({ length: 21 }, () => current.jwk) }), { status: 200 }))))?.size).toBe(0);
    expect(await readJwks(url, async () => Promise.reject(new Error("refused")))).toBeNull();
  });

  test("a read that does not finish is given up after its time limit", async () => {
    const hanging = new Response(new ReadableStream({ pull: () => new Promise(() => {}) }), { status: 200 });
    const started = Date.now();
    expect(await readJwks(`${ORIGIN}/.well-known/jwks.json`, async () => hanging)).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 15_000);

  test("only Ed25519 public keys for EdDSA are taken; a kid listed twice is not used", async () => {
    const { x } = current.jwk as { x: string };
    const shortX = base64urlEncode(base64urlDecode(x)!.slice(0, 31));
    const doc = {
      keys: [
        { ...current.jwk, kid: "good" },
        { ...current.jwk, kid: "good-sig", use: "sig", key_ops: ["verify"] },
        { kty: "RSA", kid: "rsa", n: "AQAB", e: "AQAB", alg: "RS256" },
        { kty: "EC", kid: "ec", crv: "P-256", x, y: x, alg: "ES256" },
        { ...current.jwk, kid: "x25519", crv: "X25519" },
        { ...current.jwk, kid: "alg-es256", alg: "ES256" },
        { ...current.jwk, kid: "use-enc", use: "enc" },
        { ...current.jwk, kid: "sign-only", key_ops: ["sign"] },
        { ...current.jwk, kid: "private", d: x },
        { ...current.jwk, kid: "short", x: shortX },
        { ...current.jwk, kid: "padded", x: `${x}=` },
        { ...current.jwk, kid: "" },
        { ...current.jwk, kid: "k".repeat(257) },
        { ...current.jwk, kid: "twice" },
        { ...previous.jwk, kid: "twice" },
        "not a key",
      ],
    };
    expect([...(await usableKeys(doc))!.keys()].sort()).toEqual(["good", "good-sig"]);
  });
});

describe("SIGN_IN_ORIGIN", () => {
  test("is taken only as an exact https origin (http only to loopback, for the proof)", () => {
    expect(signInOrigin("https://spaces.plannotator.ai")).toBe("https://spaces.plannotator.ai");
    expect(signInOrigin("https://sign-in.example:8443")).toBe("https://sign-in.example:8443");
    expect(signInOrigin("http://127.0.0.1:4200")).toBe("http://127.0.0.1:4200");
    expect(signInOrigin("http://localhost:4200")).toBe("http://localhost:4200");
    for (const value of [
      undefined,
      "",
      "spaces.plannotator.ai",
      "http://spaces.plannotator.ai",
      "https://spaces.plannotator.ai/",
      "https://spaces.plannotator.ai/.well-known/jwks.json",
      "https://spaces.plannotator.ai?x=1",
      "https://user:pass@spaces.plannotator.ai",
      "https://spaces.plannotator.ai:443",
      "https://Spaces.plannotator.ai",
      "ftp://spaces.plannotator.ai",
    ]) {
      expect({ value, origin: signInOrigin(value) }).toEqual({ value, origin: null });
    }
  });
});

describe("base64url", () => {
  test("only the one canonical unpadded spelling decodes", () => {
    expect(base64urlDecode("AQ")).toEqual(new Uint8Array([1]));
    expect(base64urlDecode("-_8")).toEqual(new Uint8Array([0xfb, 0xff]));
    for (const text of ["AR", "AQ==", "+/8", "A", "AQ.", "A Q"]) expect({ text, bytes: base64urlDecode(text) }).toEqual({ text, bytes: null });
  });

  test("strings are compared whole", () => {
    expect(same(USER, USER)).toBe(true);
    for (const other of ["", USER.slice(0, -1), `${USER}0`, USER.toUpperCase(), `${USER.slice(0, -1)}2`]) expect(same(USER, other)).toBe(false);
  });
});

describe("the removal ledger", () => {
  const ledgerOn = () => {
    const db = new Database(":memory:");
    // As a Durable Object's `sql.exec`: the statement runs when called, whether or not its rows are read.
    const sql: SqlLike = {
      exec: (query, ...bindings) => {
        const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
        return { toArray: () => rows };
      },
    };
    const tables = () => (db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((t) => t.name);
    const rows = () => (tables().length ? { account: db.query("SELECT * FROM account_removed").all(), signIns: db.query("SELECT * FROM sign_ins_removed ORDER BY sid").all() } : null);
    return { ledger: new RemovalLedger(sql), tables, rows };
  };
  const T = 5_000_000;

  test("asking about a user with no removals writes nothing", () => {
    const { ledger, tables } = ledgerOn();
    expect(ledger.refuses(SID, T)).toBe(false);
    expect(ledger.sweep(T)).toBeNull();
    expect(tables()).toEqual([]);
  });

  test("a removed sign-in is refused for an hour, others are not; a repeat keeps one row", () => {
    const { ledger, rows } = ledgerOn();
    expect(ledger.removeSignIn(SID, T)).toBe(T + REMOVED_SIGN_IN_KEEP_MS);
    expect(ledger.removeSignIn(SID, T)).toBe(T + REMOVED_SIGN_IN_KEEP_MS);
    expect(rows()).toEqual({ account: [], signIns: [{ sid: SID, until: T + REMOVED_SIGN_IN_KEEP_MS }] });
    expect(ledger.refuses(SID, T + REMOVED_SIGN_IN_KEEP_MS - 1)).toBe(true);
    expect(ledger.refuses("another-sign-in", T)).toBe(false);
    expect(ledger.refuses(SID, T + REMOVED_SIGN_IN_KEEP_MS)).toBe(false);
    // The 15 minutes a token lives, plus the clock allowance, are inside the hour.
    expect(REMOVED_SIGN_IN_KEEP_MS).toBeGreaterThan((15 * 60 + 2 * CLOCK_SKEW_SECONDS) * 1000);
  });

  test("a later repeat moves the end later, never earlier", () => {
    const { ledger, rows } = ledgerOn();
    ledger.removeSignIn(SID, T + 10_000);
    ledger.removeSignIn(SID, T);
    expect(rows()!.signIns).toEqual([{ sid: SID, until: T + 10_000 + REMOVED_SIGN_IN_KEEP_MS }]);
  });

  test("a removed account refuses every sign-in of that user for 30 days", () => {
    const { ledger } = ledgerOn();
    expect(ledger.removeAccount(T)).toBe(T + REMOVED_ACCOUNT_KEEP_MS);
    expect(ledger.refuses(SID, T + REMOVED_ACCOUNT_KEEP_MS - 1)).toBe(true);
    expect(ledger.refuses("any-sign-in", T + REMOVED_SIGN_IN_KEEP_MS * 2)).toBe(true);
    expect(ledger.refuses(SID, T + REMOVED_ACCOUNT_KEEP_MS)).toBe(false);
  });

  test("account and sign-in removals in either order, repeated, end the same", () => {
    const first = ledgerOn();
    first.ledger.removeAccount(T);
    first.ledger.removeSignIn(SID, T);
    first.ledger.removeAccount(T);
    const second = ledgerOn();
    second.ledger.removeSignIn(SID, T);
    second.ledger.removeSignIn(SID, T);
    second.ledger.removeAccount(T);
    expect(second.rows()).toEqual(first.rows()!);
    expect(first.ledger.refuses(SID, T)).toBe(true);
    expect(second.ledger.refuses(SID, T)).toBe(true);
  });

  test("the sweep forgets what is due and says when the next row is due", () => {
    const { ledger, rows } = ledgerOn();
    ledger.removeSignIn("sid-a", T);
    ledger.removeSignIn("sid-b", T + 1_000);
    ledger.removeAccount(T);
    expect(ledger.sweep(T + REMOVED_SIGN_IN_KEEP_MS)).toBe(T + 1_000 + REMOVED_SIGN_IN_KEEP_MS);
    expect(rows()!.signIns).toEqual([{ sid: "sid-b", until: T + 1_000 + REMOVED_SIGN_IN_KEEP_MS }]);
    expect(ledger.sweep(T + 1_000 + REMOVED_SIGN_IN_KEEP_MS)).toBe(T + REMOVED_ACCOUNT_KEEP_MS);
    expect(ledger.sweep(T + REMOVED_ACCOUNT_KEEP_MS)).toBeNull();
    expect(rows()).toEqual({ account: [], signIns: [] });
  });
});

describe("the two routes, in the Worker", () => {
  const calls: string[] = [];
  const removals = {
    removeAccount: async (user: string) => void calls.push(`account ${user}`),
    removeSignIn: async (user: string, sid: string) => void calls.push(`sign-in ${user} ${sid}`),
  };
  const deps = (over: Partial<AccountRouteDeps> = {}): AccountRouteDeps => ({ origin: ORIGIN, keys: () => keys, removals, now: () => NOW * 1000, ...over });
  const call = (method: string, path: string, token: string | null, over: Partial<AccountRouteDeps> = {}, headers: Record<string, string> = {}) =>
    accountRoute(new Request(`https://relay.plannotator.ai${path}`, { method, headers: { ...(token === null ? {} : { Authorization: `Bearer ${token}` }), ...headers } }), path, deps(over));
  const accountToken = () => signToken(current, service());
  const signInToken = () => signToken(current, service({ scope: "device:remove" }));

  test("each route does its removal and answers 204, every time it is called", async () => {
    calls.length = 0;
    const token = await accountToken();
    for (let i = 0; i < 3; i++) {
      const answer = await call("DELETE", `/v1/accounts/${USER}`, token);
      expect(answer.status).toBe(204);
      expect(await answer.text()).toBe("");
    }
    expect((await call("DELETE", `/v1/accounts/${USER}/sign-ins/${SID}`, await signInToken())).status).toBe(204);
    expect((await call("DELETE", `/v1/accounts/${USER}/sign-ins/${SID}`, await signInToken())).status).toBe(204);
    expect(calls).toEqual([`account ${USER}`, `account ${USER}`, `account ${USER}`, `sign-in ${USER} ${SID}`, `sign-in ${USER} ${SID}`]);
  });

  test("only the two DELETE paths are routes; anything else is a 404 that removes nothing", async () => {
    calls.length = 0;
    const token = await accountToken();
    for (const [method, path] of [
      ["GET", `/v1/accounts/${USER}`],
      ["POST", `/v1/accounts/${USER}`],
      ["PUT", `/v1/accounts/${USER}/sign-ins/${SID}`],
      ["DELETE", "/v1/accounts"],
      ["DELETE", "/v1/accounts/"],
      ["DELETE", `/v1/accounts/${USER}/`],
      ["DELETE", `/v1/accounts/${USER}/sign-ins`],
      ["DELETE", `/v1/accounts/${USER}/sign-ins/`],
      ["DELETE", `/v1/accounts/${USER}/devices/${SID}`],
      ["DELETE", `/v1/accounts/${USER}/sign-ins/${SID}/more`],
      ["DELETE", "/v1/accounts/has%20space"],
      ["DELETE", `/v1/accounts/${"u".repeat(129)}`],
      ["DELETE", `/v1/accounts/${USER}/sign-ins/a.b`],
    ] as const) {
      const answer = await call(method, path, token);
      expect({ method, path, status: answer.status }).toEqual({ method, path, status: 404 });
    }
    expect(calls).toEqual([]);
  });

  test("no bearer, or not a token, is a 401 that removes nothing", async () => {
    calls.length = 0;
    const path = `/v1/accounts/${USER}`;
    expect((await call("DELETE", path, null)).status).toBe(401);
    expect((await call("DELETE", path, null, {}, { Authorization: "Basic dXNlcjpwYXNz" })).status).toBe(401);
    expect((await call("DELETE", path, null, {}, { Authorization: "Bearer" })).status).toBe(401);
    expect((await call("DELETE", path, null, {}, { Authorization: `Bearer ${"a".repeat(20_000)}` })).status).toBe(401);
    expect((await call("DELETE", path, "not-a-token")).status).toBe(401);
    // A person's token on the service's route.
    expect((await call("DELETE", path, await signToken(current, person()))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  test("a good token for the other route, or another user, is a 403 that removes nothing", async () => {
    calls.length = 0;
    expect((await call("DELETE", `/v1/accounts/${USER}`, await signInToken())).status).toBe(403);
    expect((await call("DELETE", `/v1/accounts/${USER}/sign-ins/${SID}`, await accountToken())).status).toBe(403);
    expect((await call("DELETE", `/v1/accounts/${OTHER_USER}`, await accountToken())).status).toBe(403);
    expect((await call("DELETE", `/v1/accounts/${OTHER_USER}/sign-ins/${SID}`, await signInToken())).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("a 503 when it cannot check or cannot save: not set up, keys unreadable, the object failing", async () => {
    calls.length = 0;
    const token = await accountToken();
    const path = `/v1/accounts/${USER}`;
    expect((await call("DELETE", path, token, { origin: null })).status).toBe(503);
    expect((await call("DELETE", path, token, { removals: null })).status).toBe(503);
    expect((await call("DELETE", path, token, { keys: () => ({ key: async () => ({ missing: "unavailable" }) }) })).status).toBe(503);
    const failing = { removeAccount: async () => Promise.reject(new Error("storage")), removeSignIn: async () => Promise.reject(new Error("storage")) };
    expect((await call("DELETE", path, token, { removals: failing })).status).toBe(503);
    expect(calls).toEqual([]);
  });

  test("no token, user id or sign-in id reaches an answer or a log line", async () => {
    const logged: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    const answers: string[] = [];
    const tokens = [await accountToken(), await signInToken(), await signToken(current, service({ sub: OTHER_USER })), await signToken(current, service({ iat: NOW - 1000, exp: NOW - 700 }))];
    try {
      for (const token of tokens) {
        for (const path of [`/v1/accounts/${USER}`, `/v1/accounts/${USER}/sign-ins/${SID}`]) {
          for (const over of [{}, { origin: null }, { removals: { removeAccount: async () => Promise.reject(new Error(USER)), removeSignIn: async () => Promise.reject(new Error(SID)) } }]) {
            answers.push(await (await call("DELETE", path, token, over)).text());
          }
        }
      }
    } finally {
      console.log = log;
    }
    expect(logged.length).toBeGreaterThan(0);
    const told = [...logged, ...answers].join("\n");
    for (const secret of [USER, SID, OTHER_USER, ...tokens.flatMap((t) => t.split("."))]) expect(told.includes(secret)).toBe(false);
  });
});
