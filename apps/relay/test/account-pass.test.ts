/**
 * The relay pass and the tie, without wrangler: which passes the relay takes
 * (src/accounts/pass.ts), how it reads and keeps the account service's keys
 * (src/accounts/keys.ts), and the claim and untie in one mailbox's row
 * (src/accounts/tie.ts). test/account-tie.test.ts proves the routes through
 * the Worker under `wrangler dev`.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { accountOrigin, JWKS_MAX_BYTES, JWKS_PATH, KeySet, type Fetcher } from "../src/accounts/keys";
import { verifyPass } from "../src/accounts/pass";
import { claimMailbox, mailboxTie, tieSchema, untieMailbox, type SqlLike, type TieIndex } from "../src/accounts/tie";
import { makeKey, passClaims, signToken, type TestKey } from "./stand-in-account";

const ORIGIN = "https://app.plannotator.ai";
const ADA = { sub: "usr_256d7ab6ceb742339ef93d05c65baabb", sid: "67e32744-0835-41a8-8e0e-6e97dbe05b76" };
const BOB = { sub: "usr_7e3d0a9c1b2f4e6a8c4d5a6b7c8d9e0f", sid: "2a4c6e8f-0b1d-4f3a-9c5e-7d9f1b3d5f46" };
const MBX = "mbx_AAAAAAAAAAAAAAAAAAAAAA";

let key: TestKey;
let other: TestKey;
beforeAll(async () => {
  key = await makeKey("k1");
  other = await makeKey("k2");
});

/** A JWKS served by a fake fetch: the keys it lists, the URLs asked, and a clock the test moves. */
function served(list: () => TestKey[], answer?: () => Response) {
  const asked: string[] = [];
  let clock = 1_000_000;
  const fetcher: Fetcher = async (url, init) => {
    asked.push(url);
    expect(init.redirect).toBe("manual");
    return answer ? answer() : Response.json({ keys: list().map((k) => k.jwk) });
  };
  const keys = new KeySet(`${ORIGIN}${JWKS_PATH}`, fetcher, () => clock);
  return { keys, asked, advance: (ms: number) => (clock += ms), now: () => clock / 1000 };
}

describe("which passes the relay takes", () => {
  test("a pass exactly as the account service mints it is taken, from <origin>/api/auth/jwks, and names the account and the computer", async () => {
    const s = served(() => [key]);
    const pass = await signToken(key, passClaims(ORIGIN, ADA.sub, ADA.sid, Math.floor(s.now())));
    expect(await verifyPass(pass, { origin: ORIGIN, keys: s.keys, now: s.now() })).toEqual({ ok: true, ...ADA });
    expect(s.asked).toEqual(["https://app.plannotator.ai/api/auth/jwks"]);
  });

  test("refused: wrong iss, wrong aud, a door-style token for the relay's origin, expired, too long a life, not a usr_ sub, a bad signature, an unknown kid, alg none", async () => {
    const s = served(() => [key]);
    const now = Math.floor(s.now());
    const good = passClaims(ORIGIN, ADA.sub, ADA.sid, now);
    const reason = async (token: string) => {
      const verdict = await verifyPass(token, { origin: ORIGIN, keys: s.keys, now: s.now() });
      return verdict.ok ? "taken" : `${verdict.status} ${verdict.reason}`;
    };
    expect(await reason(await signToken(key, { ...good, iss: "https://plannotator-edge.plannotator.workers.dev" }))).toBe("401 iss");
    expect(await reason(await signToken(key, { ...good, aud: ["plannotator-relay"] }))).toBe("401 aud");
    // The account service's door token: aud the relay's origin, with scope and team; never a pass.
    expect(await reason(await signToken(key, { iss: ORIGIN, aud: "https://relay.plannotator.ai", sub: ADA.sub, team: "tem_1", scope: "inbox.door", jti: "j", iat: now, exp: now + 60 }))).toBe("401 aud");
    expect(await reason(await signToken(key, { ...good, iat: now - 1000, exp: now - 61 }))).toBe("401 expired");
    expect(await reason(await signToken(key, { ...good, exp: now + 3600 }))).toBe("401 lifetime");
    expect(await reason(await signToken(key, { ...good, sub: "0b6f3c1e-8d2a-4c55-9a51-2f0f6f5d8e11" }))).toBe("401 sub");
    expect(await reason(await signToken(key, { ...good, sid: undefined }))).toBe("401 sid");
    expect(await reason(await signToken(other, good, { alg: "EdDSA", kid: "k1" }))).toBe("401 signature");
    const none = (await signToken(key, good, { alg: "none", kid: "k1" })).replace(/\.[^.]+$/, ".");
    expect(await reason(none)).toBe("401 alg");
    // An unknown kid reads the keys again (more than a minute after the first read) and still finds none.
    s.advance(61_000);
    expect(await reason(await signToken(other, good))).toBe("401 unknown_kid");
    // An expired pass inside the 60 s skew is still taken.
    const later = Math.floor(s.now());
    expect(await reason(await signToken(key, { ...good, iat: later - 930, exp: later - 30 }))).toBe("taken");
  });

  test("ACCOUNT_ORIGIN is taken only as an exact https origin (or loopback http, for the proof)", () => {
    expect(accountOrigin("https://app.plannotator.ai")).toBe("https://app.plannotator.ai");
    expect(accountOrigin("https://app.plannotator.ai/")).toBeNull();
    expect(accountOrigin("http://app.plannotator.ai")).toBeNull();
    expect(accountOrigin("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(accountOrigin(undefined)).toBeNull();
  });
});

describe("the account service's keys", () => {
  test("an unknown kid reads the JWKS again at most once a minute; a key added since is found on the next allowed read", async () => {
    let list = [key];
    const s = served(() => list);
    expect("key" in (await s.keys.key("k1"))).toBe(true);
    list = [key, other];
    expect(await s.keys.key("k2")).toEqual({ missing: "not_read" });
    expect(await s.keys.key("k3")).toEqual({ missing: "not_read" });
    expect(s.asked.length).toBe(1);
    s.advance(60_000);
    expect("key" in (await s.keys.key("k2"))).toBe(true);
    expect(s.asked.length).toBe(2);
  });

  test("keys older than an hour are never used: with the JWKS unreadable since, every pass answers 503", async () => {
    let down = false;
    const s = served(() => [key], () => (down ? new Response("down", { status: 503 }) : Response.json({ keys: [key.jwk] })));
    expect("key" in (await s.keys.key("k1"))).toBe(true);
    down = true;
    s.advance(59 * 60_000);
    expect("key" in (await s.keys.key("k1"))).toBe(true);
    s.advance(2 * 60_000);
    expect(await s.keys.key("k1")).toEqual({ missing: "unavailable" });
  });

  test("a redirect or a JWKS past 64 KiB is not read: no keys", async () => {
    const moved = served(() => [], () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example/jwks" } }));
    expect(await moved.keys.key("k1")).toEqual({ missing: "unavailable" });
    const big = served(() => [], () => new Response(JSON.stringify({ keys: [key.jwk], pad: "x".repeat(JWKS_MAX_BYTES) })));
    expect(await big.keys.key("k1")).toEqual({ missing: "unavailable" });
  });
});

describe("the tie in one mailbox", () => {
  function mailbox() {
    const db = new Database(":memory:");
    // As a Durable Object's `sql.exec`: the statement runs when called, whether or not its rows are read.
    const sql: SqlLike = {
      exec: (query, ...bindings) => {
        const rows = db.query(query).all(...(bindings as never[])) as Record<string, unknown>[];
        return { toArray: () => rows };
      },
    };
    sql.exec("CREATE TABLE mailbox (secret_sha256 TEXT NOT NULL)");
    sql.exec("INSERT INTO mailbox (secret_sha256) VALUES (?)", "a".repeat(64));
    tieSchema(sql);
    const index = new Map<string, Map<string, string>>();
    let failing = false;
    const ties: TieIndex = {
      tie: async (sub, mbx, sid) => {
        if (failing) throw new Error("down");
        index.set(sub, new Map([...(index.get(sub) ?? []), [mbx, sid]]));
      },
      untie: async (sub, mbx) => void index.get(sub)?.delete(mbx),
    };
    return { sql, index, ties, fail: (on: boolean) => (failing = on) };
  }

  test("claim ties an untied mailbox; the same account again moves it to the new sign-in; another account is a 409 and changes nothing", async () => {
    const box = mailbox();
    expect(await claimMailbox(box.sql, ADA, MBX, box.ties)).toBeNull();
    expect(mailboxTie(box.sql)).toEqual(ADA);
    expect(box.index.get(ADA.sub)?.get(MBX)).toBe(ADA.sid);
    const later = { sub: ADA.sub, sid: "5e8c1a3d-7b9f-4d2e-a6c4-8b0d2f4a6c35" };
    expect(await claimMailbox(box.sql, later, MBX, box.ties)).toBeNull();
    expect(mailboxTie(box.sql)).toEqual(later);
    expect(await claimMailbox(box.sql, BOB, MBX, box.ties)).toEqual({ status: 409, code: "account_conflict" });
    expect(mailboxTie(box.sql)).toEqual(later);
    expect(box.index.get(BOB.sub)?.size ?? 0).toBe(0);
  });

  test("an account index that cannot be written ties nothing (503); untie clears the row and the index", async () => {
    const box = mailbox();
    box.fail(true);
    expect(await claimMailbox(box.sql, ADA, MBX, box.ties)).toEqual({ status: 503, code: "try_again" });
    expect(mailboxTie(box.sql)).toBeNull();
    box.fail(false);
    await claimMailbox(box.sql, ADA, MBX, box.ties);
    await untieMailbox(box.sql, MBX, box.ties);
    expect(mailboxTie(box.sql)).toBeNull();
    expect(box.index.get(ADA.sub)?.size).toBe(0);
    // Then another account may claim it.
    expect(await claimMailbox(box.sql, BOB, MBX, box.ties)).toBeNull();
  });

  test("two accounts claiming at once: one wins, the other is a 409 and is left out of its index", async () => {
    const box = mailbox();
    const [a, b] = await Promise.all([claimMailbox(box.sql, ADA, MBX, box.ties), claimMailbox(box.sql, BOB, MBX, box.ties)]);
    expect([a, b].filter((r) => r === null).length).toBe(1);
    const winner = mailboxTie(box.sql)!;
    const loser = winner.sub === ADA.sub ? BOB : ADA;
    expect(box.index.get(winner.sub)?.has(MBX)).toBe(true);
    expect(box.index.get(loser.sub)?.has(MBX)).toBe(false);
  });
});
