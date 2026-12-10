/**
 * Tying mailboxes and phones to an account (the relay and sign-in contract),
 * without wrangler: the rules in one mailbox's tables (src/accounts/ties.ts),
 * the Account object's list and alarm (src/accounts/store.ts), a removal
 * visiting every listed mailbox (src/accounts/routes.ts), and the person's
 * header (src/accounts/person.ts). test/accounts-routes.test.ts proves the same
 * through the Worker under `wrangler dev`.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { usableKeys, type Keys } from "../src/accounts/keys";
import { REMOVED_ACCOUNT_KEEP_MS, REMOVED_SIGN_IN_KEEP_MS, type SqlLike } from "../src/accounts/ledger";
import { ACCOUNT_HEADER, forwardedMailbox, forwardedPerson, forwardHeaders, personDeps, presentedPerson, type PersonDeps } from "../src/accounts/person";
import { accountRoute, accountRouteDeps, removeEverywhere, type AccountObjects } from "../src/accounts/routes";
import { AccountStore, type AlarmStorage } from "../src/accounts/store";
import {
  claimRefusal,
  deleteDeviceRows,
  deviceRefusal,
  deviceTie,
  forgetRemoved,
  mailboxTie,
  REMOVED_DEVICE_KEEP_MS,
  removedDevices,
  removedDue,
  removedField,
  removedRefusal,
  removeTies,
  tieAfterLink,
  tieDevice,
  tieMailbox,
  type Block,
  type Person,
} from "../src/accounts/ties";
import { mailboxSchema } from "../src/mailbox-schema";
import { makeKey, personClaims, serviceClaims, signToken, type TestKey } from "./stand-in-sign-in";

const ADA: Person = { sub: "0b6f3c1e-8d2a-4c55-9a51-2f0f6f5d8e11", sid: "c4a2e6f1-3b5d-4f7a-9e1c-2d4b6a8c0e13" };
const ADA_PHONE: Person = { sub: ADA.sub, sid: "9d1e7a2b-4c6f-4e8a-b0d2-1f3a5c7e9b24" };
const ADA_LATER: Person = { sub: ADA.sub, sid: "5e8c1a3d-7b9f-4d2e-a6c4-8b0d2f4a6c35" };
const BOB: Person = { sub: "7e3d0a9c-1b2f-4e6a-8c4d-5a6b7c8d9e0f", sid: "2a4c6e8f-0b1d-4f3a-9c5e-7d9f1b3d5f46" };
const MBX = "mbx_AAAAAAAAAAAAAAAAAAAAAA";
const MBX2 = "mbx_BBBBBBBBBBBBBBBBBBBBBB";

function sqlite(): { sql: SqlLike; db: Database } {
  const db = new Database(":memory:");
  // As a Durable Object's `sql.exec`: the statement runs when called, whether or not its rows are read.
  const sql: SqlLike = {
    exec: (query, ...bindings) => {
      const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
  return { sql, db };
}

/** A made mailbox, as src/mailbox.ts makes it, with devices that each hold one down item and one command. */
function mailbox(devices: string[] = []) {
  const { sql, db } = sqlite();
  mailboxSchema(sql);
  sql.exec("INSERT INTO mailbox (secret_sha256) VALUES (?)", "a".repeat(64));
  for (const id of devices) addDevice(sql, id);
  const held = () => ({
    devices: (db.query("SELECT id FROM devices ORDER BY id").all() as { id: string }[]).map((d) => d.id),
    items: (db.query("SELECT DISTINCT device_id FROM items ORDER BY device_id").all() as { device_id: string }[]).map((d) => d.device_id),
    commands: (db.query("SELECT DISTINCT device_id FROM commands ORDER BY device_id").all() as { device_id: string }[]).map((d) => d.device_id),
    secret: (db.query("SELECT secret_sha256 FROM mailbox").get() as { secret_sha256: string }).secret_sha256,
  });
  return { sql, held };
}

function addDevice(sql: SqlLike, id: string): void {
  sql.exec("INSERT INTO devices (id, secret_sha256, carriage, cursor) VALUES (?, ?, 1, 0)", id, "b".repeat(64));
  sql.exec("INSERT INTO items (device_id, n, part, cursor, data, held_at) VALUES (?, 1, 0, NULL, 'sealed', 0)", id);
  sql.exec("INSERT INTO commands (seq, device_id, id, part, data, held_at, handed) VALUES (1, ?, 'c1', 0, 'sealed', 0, 0)", id);
}

/** A block that runs the callback, counting how often it was asked. */
const counted = () => {
  let entered = 0;
  const block: Block = async (callback) => {
    entered += 1;
    return callback();
  };
  return { block, entered: () => entered };
};

describe("one mailbox's ties", () => {
  test("an untied mailbox: a device needs no token, and no removal touches it", () => {
    const box = mailbox(["dev_a", "dev_b"]);
    expect(mailboxTie(box.sql)).toBeNull();
    expect(deviceRefusal(box.sql, null)).toBeNull();
    for (const [sub, sid] of [[ADA.sub, null], [ADA.sub, ADA.sid], [BOB.sub, BOB.sid]] as const) {
      expect(removeTies(box.sql, sub, sid)).toEqual({ dropped: [], stillTied: false });
    }
    expect(box.held()).toEqual({ devices: ["dev_a", "dev_b"], items: ["dev_a", "dev_b"], commands: ["dev_a", "dev_b"], secret: "a".repeat(64) });
  });

  test("a claim: untied or the same account is allowed and records the new sign-in; another account is a 409", () => {
    const box = mailbox();
    expect(claimRefusal(box.sql, ADA)).toBeNull();
    tieMailbox(box.sql, ADA);
    expect(mailboxTie(box.sql)).toEqual(ADA);
    expect(claimRefusal(box.sql, ADA)).toBeNull();
    expect(claimRefusal(box.sql, ADA_LATER)).toBeNull();
    tieMailbox(box.sql, ADA_LATER);
    expect(mailboxTie(box.sql)).toEqual(ADA_LATER);
    expect(claimRefusal(box.sql, BOB)).toEqual({ status: 409, code: "account_conflict" });
    expect(mailboxTie(box.sql)).toEqual(ADA_LATER);
  });

  test("a claim on an untied mailbox: a device tied to another account blocks it (409); devices with no tie, or of the same account, do not", () => {
    const box = mailbox(["dev_free"]);
    expect(claimRefusal(box.sql, ADA)).toBeNull();
    addDevice(box.sql, "dev_ada");
    tieDevice(box.sql, "dev_ada", ADA_PHONE);
    expect(claimRefusal(box.sql, ADA)).toBeNull();
    expect(claimRefusal(box.sql, ADA_LATER)).toBeNull();
    addDevice(box.sql, "dev_bob");
    tieDevice(box.sql, "dev_bob", BOB);
    expect(claimRefusal(box.sql, ADA)).toEqual({ status: 409, code: "account_conflict" });
    expect(claimRefusal(box.sql, BOB)).toEqual({ status: 409, code: "account_conflict" });
    // Once that other account's devices are gone, the claim goes through.
    removeTies(box.sql, BOB.sub, null);
    expect(claimRefusal(box.sql, ADA)).toBeNull();
    expect(mailboxTie(box.sql)).toBeNull();
  });

  test("a mailbox made before account ties gains the columns and reads as untied: no token needed, a claim allowed, no removal touches it", () => {
    const { sql, db } = sqlite();
    // R1's tables, with no tie columns.
    sql.exec("CREATE TABLE mailbox (secret_sha256 TEXT NOT NULL)");
    sql.exec("CREATE TABLE devices (id TEXT PRIMARY KEY, secret_sha256 TEXT NOT NULL, carriage INTEGER NOT NULL, cursor INTEGER NOT NULL, apns_token TEXT, apns_environment TEXT)");
    sql.exec("INSERT INTO mailbox (secret_sha256) VALUES (?)", "a".repeat(64));
    sql.exec("INSERT INTO devices (id, secret_sha256, carriage, cursor) VALUES ('dev_old', ?, 1, 0)", "b".repeat(64));
    mailboxSchema(sql);
    expect(mailboxTie(sql)).toBeNull();
    expect(deviceTie(sql, "dev_old")).toBeNull();
    expect(deviceRefusal(sql, null)).toBeNull();
    expect(claimRefusal(sql, ADA)).toBeNull();
    expect(removeTies(sql, ADA.sub, null)).toEqual({ dropped: [], stillTied: false });
    expect((db.query("SELECT id FROM devices").all() as { id: string }[]).map((d) => d.id)).toEqual(["dev_old"]);
  });

  test("a tied mailbox takes a device only with a token of its own account", () => {
    const box = mailbox();
    tieMailbox(box.sql, ADA);
    expect(deviceRefusal(box.sql, null)).toEqual({ status: 401, code: "account_required" });
    expect(deviceRefusal(box.sql, BOB)).toEqual({ status: 403, code: "wrong_account" });
    expect(deviceRefusal(box.sql, ADA_PHONE)).toBeNull();
  });

  test("a tied mailbox takes a device it already ties to its account again without a token, and keeps that tie; a first registration still needs one", () => {
    const box = mailbox(["dev_phone", "dev_untied"]);
    tieMailbox(box.sql, ADA);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    expect(deviceRefusal(box.sql, null, "dev_phone")).toBeNull();
    expect(deviceTie(box.sql, "dev_phone")).toEqual(ADA_PHONE);
    // A device with no tie, a device of another account, and one the mailbox has never seen: a token is needed.
    expect(deviceRefusal(box.sql, null, "dev_untied")).toEqual({ status: 401, code: "account_required" });
    tieDevice(box.sql, "dev_untied", BOB);
    expect(deviceRefusal(box.sql, null, "dev_untied")).toEqual({ status: 401, code: "account_required" });
    expect(deviceRefusal(box.sql, null, "dev_new")).toEqual({ status: 401, code: "account_required" });
  });

  test("the account's removal unties the mailbox, drops every device in it with what it holds, and keeps the mailbox", () => {
    const box = mailbox(["dev_phone", "dev_old"]);
    tieMailbox(box.sql, ADA);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    expect(removeTies(box.sql, ADA.sub, null)).toEqual({ dropped: ["dev_old", "dev_phone"], stillTied: false });
    expect(mailboxTie(box.sql)).toBeNull();
    expect(box.held()).toEqual({ devices: [], items: [], commands: [], secret: "a".repeat(64) });
    // Free again: a device without a token, as before; a repeat finds nothing.
    expect(deviceRefusal(box.sql, null)).toBeNull();
    expect(removeTies(box.sql, ADA.sub, null)).toEqual({ dropped: [], stillTied: false });
  });

  test("the account's removal drops its phones from an untied mailbox and leaves the rest", () => {
    const box = mailbox(["dev_ada", "dev_bob", "dev_free"]);
    tieDevice(box.sql, "dev_ada", ADA_PHONE);
    tieDevice(box.sql, "dev_bob", BOB);
    expect(removeTies(box.sql, ADA.sub, null)).toEqual({ dropped: ["dev_ada"], stillTied: false });
    expect(box.held().devices).toEqual(["dev_bob", "dev_free"]);
    expect(deviceTie(box.sql, "dev_bob")).toEqual(BOB);
  });

  test("a computer's sign-in removal unties its mailbox and drops its devices; another sign-in's removal does not", () => {
    const box = mailbox(["dev_phone"]);
    tieMailbox(box.sql, ADA);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    expect(removeTies(box.sql, ADA.sub, BOB.sid)).toEqual({ dropped: [], stillTied: true });
    expect(removeTies(box.sql, BOB.sub, ADA.sid)).toEqual({ dropped: [], stillTied: false });
    expect(mailboxTie(box.sql)).toEqual(ADA);
    expect(removeTies(box.sql, ADA.sub, ADA.sid)).toEqual({ dropped: ["dev_phone"], stillTied: false });
    expect(mailboxTie(box.sql)).toBeNull();
    expect(box.held()).toEqual({ devices: [], items: [], commands: [], secret: "a".repeat(64) });
  });

  test("a phone's sign-in removal drops that phone and what it holds; the mailbox stays tied with its other devices", () => {
    const box = mailbox(["dev_phone", "dev_tablet"]);
    tieMailbox(box.sql, ADA);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    tieDevice(box.sql, "dev_tablet", ADA_LATER);
    expect(removeTies(box.sql, ADA.sub, ADA_PHONE.sid)).toEqual({ dropped: ["dev_phone"], stillTied: true });
    expect(removeTies(box.sql, ADA.sub, ADA_PHONE.sid)).toEqual({ dropped: [], stillTied: true });
    expect(mailboxTie(box.sql)).toEqual(ADA);
    expect(box.held()).toEqual({ devices: ["dev_tablet"], items: ["dev_tablet"], commands: ["dev_tablet"], secret: "a".repeat(64) });
  });

  test("a sign-in the mailbox no longer carries (claimed again since) unties nothing", () => {
    const box = mailbox(["dev_phone"]);
    tieMailbox(box.sql, ADA);
    tieMailbox(box.sql, ADA_LATER);
    expect(removeTies(box.sql, ADA.sub, ADA.sid)).toEqual({ dropped: [], stillTied: true });
    expect(mailboxTie(box.sql)).toEqual(ADA_LATER);
  });
});

describe("a dropped device stays dropped", () => {
  const T0 = 1_000_000_000;

  test("an account's removal remembers every device it dropped: re-registering one is a 409 device_removed, token or not, and hello lists them", () => {
    const box = mailbox(["dev_phone", "dev_old"]);
    tieMailbox(box.sql, ADA);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    removeTies(box.sql, ADA.sub, null, T0);
    expect(removedDevices(box.sql, T0)).toEqual(["dev_old", "dev_phone"]);
    expect(removedField(box.sql, T0)).toEqual({ removed: ["dev_old", "dev_phone"] });
    // The mailbox is untied now: without the memory a tokenless register would be taken.
    expect(deviceRefusal(box.sql, null)).toBeNull();
    expect(removedRefusal(box.sql, "dev_phone", T0 + 1)).toEqual({ status: 409, code: "device_removed" });
    expect(removedRefusal(box.sql, "dev_old", T0 + 1)).toEqual({ status: 409, code: "device_removed" });
    // A new id pairs as before.
    expect(removedRefusal(box.sql, "dev_new", T0 + 1)).toBeNull();
  });

  test("a phone's and a computer's sign-in removals remember what they drop; a tied mailbox still refuses with 409 before its tie rules", () => {
    const box = mailbox(["dev_phone", "dev_tablet"]);
    tieMailbox(box.sql, ADA);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    tieDevice(box.sql, "dev_tablet", ADA_LATER);
    removeTies(box.sql, ADA.sub, ADA_PHONE.sid, T0);
    expect(removedDevices(box.sql, T0)).toEqual(["dev_phone"]);
    expect(removedRefusal(box.sql, "dev_phone", T0)).toEqual({ status: 409, code: "device_removed" });
    expect(removedRefusal(box.sql, "dev_tablet", T0)).toBeNull();
    removeTies(box.sql, ADA.sub, ADA.sid, T0 + 5);
    expect(removedDevices(box.sql, T0 + 5)).toEqual(["dev_phone", "dev_tablet"]);
  });

  test("a device deleted any other way (the Inbox's DELETE, a start-over) is not remembered and registers again", () => {
    const box = mailbox(["dev_phone"]);
    deleteDeviceRows(box.sql, "dev_phone");
    expect(removedRefusal(box.sql, "dev_phone", T0)).toBeNull();
    expect(removedDevices(box.sql, T0)).toEqual([]);
    expect(removedField(box.sql, T0)).toEqual({});
    expect(removedDue(box.sql)).toBeNull();
  });

  test("after 30 days the id is free: not refused, not in hello, and the alarm deletes the row", () => {
    const box = mailbox(["dev_phone", "dev_later"]);
    tieDevice(box.sql, "dev_phone", ADA_PHONE);
    tieDevice(box.sql, "dev_later", ADA_LATER);
    removeTies(box.sql, ADA.sub, ADA_PHONE.sid, T0);
    removeTies(box.sql, ADA.sub, ADA_LATER.sid, T0 + 1_000);
    expect(removedDue(box.sql)).toBe(T0 + REMOVED_DEVICE_KEEP_MS);
    const due = T0 + REMOVED_DEVICE_KEEP_MS;
    expect(removedRefusal(box.sql, "dev_phone", due - 1)).toEqual({ status: 409, code: "device_removed" });
    // Free at the due time, even before the alarm has run.
    expect(removedRefusal(box.sql, "dev_phone", due)).toBeNull();
    expect(removedField(box.sql, due)).toEqual({ removed: ["dev_later"] });
    forgetRemoved(box.sql, due);
    expect(removedDue(box.sql)).toBe(T0 + 1_000 + REMOVED_DEVICE_KEEP_MS);
    forgetRemoved(box.sql, T0 + 1_000 + REMOVED_DEVICE_KEEP_MS);
    expect(removedDue(box.sql)).toBeNull();
    expect(removedField(box.sql, T0)).toEqual({});
  });

  test("an untied, never signed-in mailbox: no removal remembers anything, every id registers, hello has no removed", () => {
    const box = mailbox(["dev_a", "dev_b"]);
    for (const [sub, sid] of [[ADA.sub, null], [ADA.sub, ADA.sid], [BOB.sub, BOB.sid]] as const) removeTies(box.sql, sub, sid, T0);
    for (const id of ["dev_a", "dev_b", "dev_c"]) expect(removedRefusal(box.sql, id, T0) ?? deviceRefusal(box.sql, null)).toBeNull();
    expect(removedField(box.sql, T0)).toEqual({});
    expect(removedDue(box.sql)).toBeNull();
    expect(box.held().devices).toEqual(["dev_a", "dev_b"]);
  });

  test("a mailbox made before this gains the table on its first request and remembers nothing", () => {
    const { sql } = sqlite();
    sql.exec("CREATE TABLE mailbox (secret_sha256 TEXT NOT NULL)");
    sql.exec("CREATE TABLE devices (id TEXT PRIMARY KEY, secret_sha256 TEXT NOT NULL, carriage INTEGER NOT NULL, cursor INTEGER NOT NULL, apns_token TEXT, apns_environment TEXT)");
    sql.exec("INSERT INTO mailbox (secret_sha256) VALUES (?)", "a".repeat(64));
    mailboxSchema(sql);
    mailboxSchema(sql);
    expect(removedDevices(sql, T0)).toEqual([]);
    expect(removedRefusal(sql, "dev_old", T0)).toBeNull();
  });
});

describe("a tie waits for the Account object", () => {
  test("listed: written inside the block", async () => {
    const box = mailbox();
    const gate = counted();
    const asked: Person[] = [];
    const refused = await tieAfterLink(ADA, async (p) => (asked.push(p), "ok"), gate.block, () => claimRefusal(box.sql, ADA), () => tieMailbox(box.sql, ADA));
    expect(refused).toBeNull();
    expect(asked).toEqual([ADA]);
    expect(gate.entered()).toBe(1);
    expect(mailboxTie(box.sql)).toEqual(ADA);
  });

  test("a removed account or sign-in is a 401, an unreachable Account object a 503; nothing is written either way", async () => {
    const box = mailbox();
    const write = () => tieMailbox(box.sql, ADA);
    expect(await tieAfterLink(ADA, async () => "refused", counted().block, () => null, write)).toEqual({ status: 401, code: "unauthorized" });
    expect(await tieAfterLink(ADA, async () => Promise.reject(new Error("unreachable")), counted().block, () => null, write)).toEqual({ status: 503, code: "try_again" });
    expect(await tieAfterLink(ADA, async () => "maybe" as "ok", counted().block, () => null, write)).toEqual({ status: 503, code: "try_again" });
    expect(mailboxTie(box.sql)).toBeNull();
  });

  test("a refusal from the mailbox's own rules asks no Account object", async () => {
    const box = mailbox();
    tieMailbox(box.sql, BOB);
    let asked = 0;
    const refused = await tieAfterLink(ADA, async () => (asked++, "ok"), counted().block, () => claimRefusal(box.sql, ADA), () => tieMailbox(box.sql, ADA));
    expect(refused).toEqual({ status: 409, code: "account_conflict" });
    expect(asked).toBe(0);
    expect(mailboxTie(box.sql)).toEqual(BOB);
  });
});

/** An Account object's store on its own SQLite, with an alarm the test reads and a clock it moves. */
function account(start = 5_000_000) {
  const { sql, db } = sqlite();
  const clock = { now: start };
  const storage = { alarm: null as number | null, deleted: 0 };
  const alarms: AlarmStorage = {
    getAlarm: async () => storage.alarm,
    setAlarm: async (at) => void (storage.alarm = at),
    deleteAll: async () => {
      storage.deleted += 1;
      storage.alarm = null;
      for (const { name } of db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) db.run(`DROP TABLE ${name}`);
    },
  };
  const store = new AccountStore(sql, alarms, () => clock.now);
  /** As the runtime runs an alarm: it is no longer set while the handler runs. */
  const fire = async () => {
    storage.alarm = null;
    await store.alarm();
  };
  return { store, clock, storage, fire };
}

describe("the Account object", () => {
  test("lists a mailbox once per tie; a removed sign-in is refused for an hour, a removed account for 30 days", async () => {
    const { store, clock } = account();
    expect(store.link(MBX, ADA.sid)).toBe("ok");
    expect(store.link(MBX, ADA.sid)).toBe("ok");
    expect(store.links().map((l) => l.mailbox)).toEqual([MBX]);
    await store.removeSignIn(ADA_PHONE.sid);
    expect(store.link(MBX, ADA_PHONE.sid)).toBe("refused");
    expect(store.link(MBX2, ADA.sid)).toBe("ok");
    clock.now += REMOVED_SIGN_IN_KEEP_MS;
    expect(store.link(MBX, ADA_PHONE.sid)).toBe("ok");
    await store.removeAccount();
    clock.now += REMOVED_ACCOUNT_KEEP_MS - 1;
    for (const sid of [ADA.sid, ADA_PHONE.sid, "any-sign-in"]) expect(store.link(MBX, sid)).toBe("refused");
    clock.now += 1;
    expect(store.link(MBX, ADA.sid)).toBe("ok");
  });

  test("a mailbox is forgotten only when nothing linked it again since the removal read the list", async () => {
    const { store } = account();
    store.link(MBX, ADA.sid);
    const [seen] = await store.removeSignIn(ADA_PHONE.sid);
    store.link(MBX, ADA.sid);
    store.forget(MBX, seen!.gen);
    expect(store.links().map((l) => l.mailbox)).toEqual([MBX]);
    const [now] = store.links();
    store.forget(MBX, now!.gen);
    expect(store.links()).toEqual([]);
  });

  test("a mailbox forgotten and linked again gets a new gen, never one a removal still holds", () => {
    const { store } = account();
    store.link(MBX, ADA.sid);
    const [first] = store.links();
    store.forget(MBX, first!.gen);
    expect(store.links()).toEqual([]);
    store.link(MBX, ADA_LATER.sid);
    const [again] = store.links();
    expect(again!.gen).toBeGreaterThan(first!.gen);
    store.forget(MBX, first!.gen);
    expect(store.links()).toEqual([again!]);
  });

  test("the alarm: armed by a removal, forgets what is due, and deletes the storage only when no mailbox is listed", async () => {
    const { store, clock, storage, fire } = account();
    store.link(MBX, ADA.sid);
    await store.removeSignIn(ADA_PHONE.sid);
    expect(storage.alarm).toBe(clock.now + REMOVED_SIGN_IN_KEEP_MS);
    clock.now = storage.alarm!;
    await fire();
    // The ledger is empty, but a mailbox is still tied: the list stays, and so does the account's object.
    expect(storage.deleted).toBe(0);
    expect(store.links().map((l) => l.mailbox)).toEqual([MBX]);
    expect(store.link(MBX, ADA_PHONE.sid)).toBe("ok");

    const links = await store.removeAccount();
    expect(storage.alarm).toBe(clock.now + REMOVED_ACCOUNT_KEEP_MS);
    for (const link of links) store.forget(link.mailbox, link.gen);
    clock.now = storage.alarm!;
    await fire();
    expect(storage.deleted).toBe(1);
    expect(store.links()).toEqual([]);
  });

  test("an earlier due time moves the alarm earlier, never later", async () => {
    const { store, clock, storage, fire } = account();
    await store.removeAccount();
    expect(storage.alarm).toBe(clock.now + REMOVED_ACCOUNT_KEEP_MS);
    await store.removeSignIn(ADA.sid);
    expect(storage.alarm).toBe(clock.now + REMOVED_SIGN_IN_KEEP_MS);
    clock.now += 1_000;
    await store.removeAccount();
    expect(storage.alarm).toBe(clock.now - 1_000 + REMOVED_SIGN_IN_KEEP_MS);
    clock.now = storage.alarm!;
    await fire();
    expect(storage.alarm).toBe(5_000_000 + 1_000 + REMOVED_ACCOUNT_KEEP_MS);
    expect(storage.deleted).toBe(0);
  });
});

describe("a removal visits every listed mailbox", () => {
  /** One Account object and two mailboxes, wired as the Worker wires them, with a mailbox the test can make unreachable. */
  function world() {
    const ada = account();
    const boxes = new Map([MBX, MBX2].map((id) => [id, mailbox(["dev_phone", "dev_free"])]));
    const down = new Set<string>();
    const accounts: AccountObjects = {
      removeAccount: async () => ada.store.removeAccount(),
      removeSignIn: async (_user, sid) => ada.store.removeSignIn(sid),
      forget: async (_user, link) => ada.store.forget(link.mailbox, link.gen),
    };
    const visit = async (id: string, user: string, sid: string | null) => {
      if (down.has(id)) throw new Error("unreachable");
      return removeTies(boxes.get(id)!.sql, user, sid).stillTied;
    };
    /** The computer of MBX signed in; a phone of the same person in MBX2's untied mailbox. */
    const tie = () => {
      ada.store.link(MBX, ADA.sid);
      tieMailbox(boxes.get(MBX)!.sql, ADA);
      tieDevice(boxes.get(MBX)!.sql, "dev_phone", ADA_PHONE);
      ada.store.link(MBX2, ADA_PHONE.sid);
      tieDevice(boxes.get(MBX2)!.sql, "dev_phone", ADA_PHONE);
    };
    return { ada, boxes, down, accounts, visit, tie };
  }

  test("the account: both mailboxes visited, the tied one untied, its devices and the person's phone dropped, and both unlisted", async () => {
    const w = world();
    w.tie();
    await removeEverywhere(w.accounts, w.visit, ADA.sub, null);
    expect(mailboxTie(w.boxes.get(MBX)!.sql)).toBeNull();
    expect(w.boxes.get(MBX)!.held().devices).toEqual([]);
    expect(w.boxes.get(MBX2)!.held().devices).toEqual(["dev_free"]);
    expect(w.ada.store.links()).toEqual([]);
    // A repeat, and a sign-in's removal after the account's, change nothing and still succeed.
    await removeEverywhere(w.accounts, w.visit, ADA.sub, null);
    await removeEverywhere(w.accounts, w.visit, ADA.sub, ADA_PHONE.sid);
    expect(w.boxes.get(MBX2)!.held().devices).toEqual(["dev_free"]);
  });

  test("a phone's sign-in: only that phone, in every mailbox; the computer's mailbox stays tied and listed", async () => {
    const w = world();
    w.tie();
    await removeEverywhere(w.accounts, w.visit, ADA.sub, ADA_PHONE.sid);
    expect(mailboxTie(w.boxes.get(MBX)!.sql)).toEqual(ADA);
    expect(w.boxes.get(MBX)!.held().devices).toEqual(["dev_free"]);
    expect(w.boxes.get(MBX2)!.held().devices).toEqual(["dev_free"]);
    expect(w.ada.store.links().map((l) => l.mailbox)).toEqual([MBX]);
  });

  test("a mailbox that cannot be reached fails the call (503), and the retry finishes it", async () => {
    const w = world();
    w.tie();
    w.down.add(MBX);
    await expect(removeEverywhere(w.accounts, w.visit, ADA.sub, ADA.sid)).rejects.toThrow();
    expect(mailboxTie(w.boxes.get(MBX)!.sql)).toEqual(ADA);
    // A token of the removed sign-in can no longer tie anything meanwhile.
    expect(w.ada.store.link(MBX, ADA.sid)).toBe("refused");
    w.down.delete(MBX);
    await removeEverywhere(w.accounts, w.visit, ADA.sub, ADA.sid);
    expect(mailboxTie(w.boxes.get(MBX)!.sql)).toBeNull();
    expect(w.boxes.get(MBX)!.held().devices).toEqual([]);
    expect(w.ada.store.links().map((l) => l.mailbox)).toEqual([MBX2]);
  });

  test("two removals together, the mailbox claimed again between them: the late one's forget keeps the new link, and the account's removal still visits it", async () => {
    const w = world();
    const box = w.boxes.get(MBX)!;
    w.ada.store.link(MBX, ADA.sid);
    tieMailbox(box.sql, ADA);
    // R1 and R2, the same sign-in's removal sent twice: both recorded, both read the same list.
    const r1 = await w.ada.store.removeSignIn(ADA.sid);
    const r2 = await w.ada.store.removeSignIn(ADA.sid);
    expect(r2).toEqual(r1);
    // R1 visits, unties, and forgets.
    expect(removeTies(box.sql, ADA.sub, ADA.sid).stillTied).toBe(false);
    for (const link of r1) w.ada.store.forget(link.mailbox, link.gen);
    // R2 visits and finds nothing tied, but has not forgotten yet.
    expect(removeTies(box.sql, ADA.sub, ADA.sid).stillTied).toBe(false);
    // The computer claims its mailbox again with a new sign-in.
    expect(await tieAfterLink(ADA_LATER, async (p) => w.ada.store.link(MBX, p.sid), counted().block, () => claimRefusal(box.sql, ADA_LATER), () => tieMailbox(box.sql, ADA_LATER))).toBeNull();
    // R2's late forget.
    for (const link of r2) w.ada.store.forget(link.mailbox, link.gen);
    expect(w.ada.store.links().map((l) => l.mailbox)).toEqual([MBX]);
    // The account's removal still finds the mailbox, unties it, and unlists it.
    await removeEverywhere(w.accounts, w.visit, ADA.sub, null);
    expect(mailboxTie(box.sql)).toBeNull();
    expect(w.ada.store.links()).toEqual([]);
  });
});

describe("the kill switch, SIGN_IN_ORIGIN = \"\"", () => {
  /** The Worker's env with the switch on: any object reached would throw. */
  const env = {
    SIGN_IN_ORIGIN: "",
    ACCOUNT: { idFromName: () => { throw new Error("Account object reached"); }, get: () => { throw new Error("Account object reached"); } },
    MAILBOX: { idFromName: () => { throw new Error("mailbox object reached"); }, get: () => { throw new Error("mailbox object reached"); } },
  } as unknown as Parameters<typeof personDeps>[0];

  test("both removal routes answer 503 and reach no object; a person's token answers 503; no header is as before", async () => {
    const log = console.log;
    console.log = () => {};
    try {
      for (const path of [`/v1/accounts/${ADA.sub}`, `/v1/accounts/${ADA.sub}/sign-ins/${ADA.sid}`]) {
        const answer = await accountRoute(new Request(`https://relay.plannotator.ai${path}`, { method: "DELETE", headers: { Authorization: "Bearer a.service.token" } }), path, accountRouteDeps(env));
        expect(answer.status).toBe(503);
        expect(((await answer.json()) as { code: string }).code).toBe("sign_in_unavailable");
      }
      const tying = new Request("https://relay.plannotator.ai/v1/mailboxes", { method: "POST", headers: { [ACCOUNT_HEADER]: "a.person.token" } });
      expect(await presentedPerson(tying, personDeps(env))).toEqual({ refusal: { status: 503, code: "sign_in_unavailable" } });
      expect(await presentedPerson(new Request("https://relay.plannotator.ai/v1/mailboxes", { method: "POST" }), personDeps(env))).toEqual({ person: null });
    } finally {
      console.log = log;
    }
  });
});

describe("the person's header", () => {
  const ORIGIN = "https://sign-in.example";
  let key: TestKey;
  let keys: Keys;
  beforeAll(async () => {
    key = await makeKey("key-current");
    const held = (await usableKeys({ keys: [key.jwk] }))!;
    keys = { key: async (kid) => (held.has(kid) ? { key: held.get(kid)! } : { missing: "unknown_kid" }) };
  });
  const deps = (over: Partial<PersonDeps> = {}): PersonDeps => ({ origin: ORIGIN, keys: () => keys, now: () => Date.now(), ...over });
  const request = (token?: string) => new Request("https://relay.plannotator.ai/v1/mailboxes", { method: "POST", headers: token === undefined ? {} : { [ACCOUNT_HEADER]: token } });

  test("absent: no person, and no key is read", async () => {
    let read = 0;
    expect(await presentedPerson(request(), deps({ keys: () => ({ key: async () => (read++, { missing: "unavailable" }) }) }))).toEqual({ person: null });
    expect(read).toBe(0);
  });

  test("a person's token names its user and sign-in; anything else is refused", async () => {
    expect(await presentedPerson(request(await signToken(key, personClaims(ORIGIN, ADA.sub, ADA.sid))), deps())).toEqual({ person: ADA });
    for (const token of ["", "  ", "not-a-token", await signToken(key, serviceClaims(ORIGIN, ADA.sub, "account:delete")), await signToken(key, personClaims("https://elsewhere.example", ADA.sub, ADA.sid))]) {
      expect(await presentedPerson(request(token), deps())).toEqual({ refusal: { status: 401, code: "unauthorized" } });
    }
    const good = await signToken(key, personClaims(ORIGIN, ADA.sub, ADA.sid));
    expect(await presentedPerson(request(good), deps({ origin: null }))).toEqual({ refusal: { status: 503, code: "sign_in_unavailable" } });
    expect(await presentedPerson(request(good), deps({ keys: () => ({ key: async () => ({ missing: "not_read" }) }) }))).toEqual({ refusal: { status: 503, code: "sign_in_unavailable" } });
  });

  test("never forwarded to the mailbox object; a client cannot pose as the Worker's verified person", () => {
    const forged = new Request("https://relay.plannotator.ai/v1/mailboxes/x/devices/dev_a", {
      method: "PUT",
      headers: { [ACCOUNT_HEADER]: "the-token", "x-relay-tie-sub": BOB.sub, "x-relay-tie-sid": BOB.sid, "x-relay-mailbox": MBX2, Authorization: "Bearer secret" },
    });
    const plain = forwardHeaders(forged, MBX, null);
    expect(plain.has(ACCOUNT_HEADER)).toBe(false);
    expect(forwardedPerson(plain)).toBeNull();
    expect(forwardedMailbox(plain)).toBe(MBX);
    expect(plain.get("authorization")).toBe("Bearer secret");
    const verified = forwardHeaders(forged, MBX, ADA);
    expect(forwardedPerson(verified)).toEqual(ADA);
    expect([...verified.values()].some((value) => value.includes("the-token"))).toBe(false);
  });

  test("no token, user id or sign-in id reaches a log line or a refusal", async () => {
    const logged: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    const tokens = [await signToken(key, personClaims(ORIGIN, ADA.sub, ADA.sid, 1_000)), await signToken(key, personClaims("https://elsewhere.example", ADA.sub, ADA.sid))];
    const told: string[] = [];
    try {
      for (const token of tokens) for (const over of [{}, { origin: null }]) told.push(JSON.stringify(await presentedPerson(request(token), deps(over))));
    } finally {
      console.log = log;
    }
    expect(logged.length).toBeGreaterThan(0);
    const all = [...logged, ...told].join("\n");
    for (const secret of [ADA.sub, ADA.sid, ...tokens.flatMap((t) => t.split("."))]) expect(all.includes(secret)).toBe(false);
  });
});
