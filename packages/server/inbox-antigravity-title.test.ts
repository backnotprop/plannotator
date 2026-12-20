/**
 * An Antigravity session named by its conversation's own title (inbox-antigravity-title.ts, issue #4349). What this
 * catches: the given and generated titles swapped or lost; a server that is down, refuses, hangs, redirects or
 * answers too much taken as a title (or left to hang the call); the files not read when the server is away, read in
 * the wrong order, or read again when nothing changed; the WAL database opened in a way that throws, or as immutable
 * while a `-wal` holds rows not checkpointed; a corrupt or locked database throwing; a proto text title with escapes
 * read wrong; a long or control-character title shown as it is; the name not following a title that changes, or
 * dropped when nothing could be read; two sessions sharing a name; and a live wake-only session's name dropped from
 * the list read, or lost once it ends.
 *
 * Made-up conversations and titles in temp folders; stand-in servers on 127.0.0.1 port 0. No Inbox starts, the real
 * agy and App are never run, and no real Antigravity folder is read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import {
  antigravityPbtxtTitle,
  antigravitySummaryRow,
  antigravityTitleLive,
  createAntigravityNames,
  createAntigravityTitles,
  INBOX_ANTIGRAVITY_LIVE_HOLD_MS,
  type AntigravityNames,
} from "./inbox-antigravity-title";
import { createInboxSessionLabels, inboxListSessionNames } from "./inbox-session-labels";
import { createInboxLiveSessions, INBOX_SESSION_LABEL_MAX, INBOX_WAKE_ONLY_LIVE_MS } from "./inbox-sessions";
import { createFakeAgyConversationServer, type FakeAgyConversationServer } from "../../tests/helpers/fake-agy";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const ONE = "6640fa39-c263-49df-b314-312ed85b242f";
const TWO = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const TOKEN = "csrf-token-0123456789abcdef";

const roots: string[] = [];
const servers: FakeAgyConversationServer[] = [];
const held: Database[] = [];
afterEach(() => {
  for (const db of held.splice(0)) db.close();
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-agy-title-")));
  roots.push(root);
  return root;
};
const standIn = () => {
  const server = createFakeAgyConversationServer(TOKEN);
  servers.push(server);
  return server;
};
/** A port nothing listens on: one a stand-in had, now closed. */
const closedAddress = () => {
  const server = createFakeAgyConversationServer(TOKEN);
  server.stop();
  return server.address;
};

/** A data folder with a summaries database in WAL mode (its writer left open: the `-wal` is there) and pbtxt files. */
function dataDir(rows: { id: string; title?: string; preview?: string }[] = [], pbtxt: Record<string, string> = {}) {
  const dir = scratch();
  const path = join(dir, "conversation_summaries.db");
  const db = new Database(path);
  db.run("PRAGMA journal_mode = wal");
  db.run(`CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", preview TEXT NOT NULL DEFAULT "", parent_conversation_id TEXT NOT NULL DEFAULT "")`);
  for (const row of rows) db.run("INSERT INTO conversation_summaries (conversation_id, title, preview) VALUES (?, ?, ?)", [row.id, row.title ?? "", row.preview ?? ""]);
  held.push(db);
  if (Object.keys(pbtxt).length > 0) mkdirSync(join(dir, "annotations"), { recursive: true });
  for (const [id, text] of Object.entries(pbtxt)) writeFileSync(join(dir, "annotations", `${id}.pbtxt`), text);
  return { dir, path, db };
}

/** The same database cleanly checkpointed: a copy of the `.db` alone, still WAL mode, with no `-wal` or `-shm`. */
function checkpointedCopy(rows: { id: string; title?: string; preview?: string }[]) {
  const source = dataDir(rows);
  source.db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  const dir = scratch();
  const path = join(dir, "conversation_summaries.db");
  copyFileSync(source.path, path);
  return { dir, path };
}

describe("live: GetConversation on the server that holds it", () => {
  test("the given title is the label, the generated one the title; asked as Antigravity asks, with the token", async () => {
    const server = standIn();
    server.set(ONE, { title: "Add jitter to fern-api retries", summary: "Retry Jitter For Fern API" });
    expect(await antigravityTitleLive(ONE, { address: server.address, token: TOKEN })).toEqual({ label: "Add jitter to fern-api retries", title: "Retry Jitter For Fern API" });
    expect(server.requests()).toEqual([{ path: "/product.v1.ConversationService/GetConversation", tokenOk: true, conversation: ONE }]);
  });

  test("only a generated title, or none yet: what there is", async () => {
    const server = standIn();
    server.set(ONE, { summary: "Write retry docs" });
    server.set(TWO, {});
    expect(await antigravityTitleLive(ONE, { address: server.address, token: TOKEN })).toEqual({ title: "Write retry docs" });
    expect(await antigravityTitleLive(TWO, { address: server.address, token: TOKEN })).toEqual({});
  });

  test("a refusal, a server that is down, a redirect, a hang or an answer too big: no answer, within the time limit", async () => {
    const server = standIn();
    server.set(ONE, { title: "Add jitter to fern-api retries" });
    expect(await antigravityTitleLive(ONE, { address: server.address, token: "wrong-token-0123456789" })).toBeNull();
    expect(await antigravityTitleLive(TWO, { address: server.address, token: TOKEN })).toBeNull();
    expect(await antigravityTitleLive(ONE, { address: closedAddress(), token: TOKEN })).toBeNull();
    expect(await antigravityTitleLive(ONE, { address: server.address, token: TOKEN }, { maxBytes: 40 })).toBeNull();

    const redirect = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 307, headers: { location: `http://${server.address}/product.v1.ConversationService/GetConversation` } }) });
    const hang = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
    // Headers and the start of a body, then nothing more.
    const stall = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"state": {"summary": "Write re'));
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });
    try {
      expect(await antigravityTitleLive(ONE, { address: `localhost:${redirect.port}`, token: TOKEN })).toBeNull();
      let started = Date.now();
      expect(await antigravityTitleLive(ONE, { address: `localhost:${hang.port}`, token: TOKEN }, { timeoutMs: 200 })).toBeNull();
      expect(Date.now() - started).toBeLessThan(2000);
      started = Date.now();
      expect(await antigravityTitleLive(ONE, { address: `localhost:${stall.port}`, token: TOKEN }, { timeoutMs: 200 })).toBeNull();
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      redirect.stop(true);
      hang.stop(true);
      stall.stop(true);
    }
    // The redirect was not followed: the stand-in heard only the asks above.
    expect(server.requests()).toHaveLength(3);
  });

  test("only this computer: an address off loopback is never asked, and localhost is asked at 127.0.0.1", async () => {
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      return Response.json({ state: { summary: "Write retry docs" } });
    };
    expect(await antigravityTitleLive(ONE, { address: "example.com:443", token: TOKEN }, { fetch })).toBeNull();
    expect(await antigravityTitleLive(ONE, { address: "10.0.0.5:57930", token: TOKEN }, { fetch })).toBeNull();
    expect(await antigravityTitleLive(ONE, { address: "localhost:57930", token: TOKEN }, { fetch })).toEqual({ title: "Write retry docs" });
    expect(asked).toEqual(["http://127.0.0.1:57930/product.v1.ConversationService/GetConversation"]);
  });
});

describe("the files, when the server is away", () => {
  test("the server down: the pbtxt's title; no pbtxt: the database's title; no title there: its preview", async () => {
    const files = dataDir(
      [
        { id: ONE, title: "From the database", preview: "From the database" },
        { id: TWO, preview: "Write retry docs" },
      ],
      { [ONE]: 'title: "Add jitter to fern-api retries"\n' },
    );
    const titles = createAntigravityTitles();
    const away = { address: closedAddress(), token: TOKEN };
    expect(await titles.titleOf(ONE, { server: away, dataDirs: [files.dir] })).toEqual({ label: "Add jitter to fern-api retries" });
    expect(await titles.titleOf(TWO, { server: away, dataDirs: [files.dir] })).toEqual({ title: "Write retry docs" });

    const noPbtxt = dataDir([{ id: ONE, title: "Add jitter to fern-api retries", preview: "Add jitter to fern-api retries" }]);
    expect(await titles.titleOf(ONE, { server: null, dataDirs: [noPbtxt.dir] })).toEqual({ label: "Add jitter to fern-api retries", title: "Add jitter to fern-api retries" });
  });

  test("the server answers: its answer stands over the files", async () => {
    const server = standIn();
    server.set(ONE, { summary: "Live title" });
    const files = dataDir([{ id: ONE, preview: "Stale title" }]);
    expect(await createAntigravityTitles().titleOf(ONE, { server: { address: server.address, token: TOKEN }, dataDirs: [files.dir] })).toEqual({ title: "Live title" });
  });

  test("a sub-agent's row or one not written yet (empty preview), or no files at all: no title", async () => {
    const files = dataDir([{ id: ONE }]);
    const titles = createAntigravityTitles();
    expect(antigravitySummaryRow(files.path, ONE, true)).toEqual({ title: "", preview: "" });
    expect(await titles.titleOf(ONE, { server: null, dataDirs: [files.dir] })).toBeNull();
    expect(await titles.titleOf(TWO, { server: null, dataDirs: [scratch()] })).toBeNull();
  });

  test("a live answer with no name is no answer: the files are read, and nothing is cleared when they say nothing", async () => {
    const server = standIn();
    server.set(ONE, {});
    server.set(TWO, {});
    const files = dataDir([{ id: ONE, preview: "Write retry docs" }]);
    const titles = createAntigravityTitles();
    const at = { address: server.address, token: TOKEN };
    expect(await titles.titleOf(ONE, { server: at, dataDirs: [files.dir] })).toEqual({ title: "Write retry docs" });
    expect(await titles.titleOf(TWO, { server: at, dataDirs: [files.dir] })).toBeNull();
  });

  test("a database without the conversation's row is not an answer: the next product's folder is read", async () => {
    const cli = dataDir([{ id: TWO, preview: "Another conversation" }]);
    const app = dataDir([{ id: ONE, title: "Add jitter to fern-api retries" }]);
    expect(antigravitySummaryRow(cli.path, ONE, true)).toBeNull();
    const titles = createAntigravityTitles();
    expect(await titles.titleOf(ONE, { server: null, dataDirs: [cli.dir, app.dir] })).toEqual({ label: "Add jitter to fern-api retries" });
    // A row absent everywhere keeps the name the session had: nothing is noted or cleared.
    const noted: unknown[] = [];
    const names = createAntigravityNames({ titleOf: (c) => titles.titleOf(c, { server: null, dataDirs: [cli.dir] }), note: (...a) => noted.push(a), name: () => {} });
    await names.refresh(ONE);
    expect(noted).toEqual([]);
  });

  test("a name from the live answer stands while the live call fails, until the files change or a few minutes pass", async () => {
    const server = standIn();
    server.set(ONE, { summary: "Live title" });
    const files = dataDir([{ id: ONE, preview: "File title" }]);
    const clock = { t: 1_000_000 };
    const titles = createAntigravityTitles({ now: () => clock.t });
    const up = { server: { address: server.address, token: TOKEN }, dataDirs: [files.dir] };
    const down = { server: { address: closedAddress(), token: TOKEN }, dataDirs: [files.dir] };
    expect(await titles.titleOf(ONE, up)).toEqual({ title: "Live title" });
    clock.t += 60_000;
    expect(await titles.titleOf(ONE, down)).toEqual({ title: "Live title" });
    clock.t += INBOX_ANTIGRAVITY_LIVE_HOLD_MS;
    expect(await titles.titleOf(ONE, down)).toEqual({ title: "File title" });

    // Back up, then the files change after that answer: theirs is newer.
    expect(await titles.titleOf(ONE, up)).toEqual({ title: "Live title" });
    files.db.run("UPDATE conversation_summaries SET preview = ? WHERE conversation_id = ?", ["Renamed since", ONE]);
    expect(await titles.titleOf(ONE, down)).toEqual({ title: "Renamed since" });
  });

  test("WAL: read-only while the -wal is there (rows not checkpointed included); immutable only when it is not", () => {
    const open = dataDir([{ id: ONE, preview: "Only in the WAL" }]);
    expect(existsSync(`${open.path}-wal`)).toBe(true);
    expect(antigravitySummaryRow(open.path, ONE, true)).toEqual({ title: "", preview: "Only in the WAL" });

    const clean = checkpointedCopy([{ id: ONE, preview: "Checkpointed" }]);
    expect(existsSync(`${clean.path}-wal`)).toBe(false);
    // With no -wal it is read from its bytes, on every platform (a read-only open fails on macOS and writes a -shm on Linux).
    expect(antigravitySummaryRow(clean.path, ONE, false)).toEqual({ title: "", preview: "Checkpointed" });
    // Reading left no -wal or -shm behind.
    expect(existsSync(`${clean.path}-wal`) || existsSync(`${clean.path}-shm`)).toBe(false);
  });

  test("a corrupt or locked database: no title, no throw, no wait", async () => {
    const corrupt = scratch();
    writeFileSync(join(corrupt, "conversation_summaries.db"), "not a database at all, just text".repeat(64));
    const titles = createAntigravityTitles();
    expect(await titles.titleOf(ONE, { server: null, dataDirs: [corrupt] })).toBeNull();

    const locked = scratch();
    const path = join(locked, "conversation_summaries.db");
    const writer = new Database(path);
    held.push(writer);
    writer.run(`CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT "", preview TEXT NOT NULL DEFAULT "")`);
    writer.run("INSERT INTO conversation_summaries VALUES (?, ?, ?)", [ONE, "", "Hidden"]);
    writer.run("BEGIN EXCLUSIVE");
    writer.run("UPDATE conversation_summaries SET preview = 'Changing' WHERE conversation_id = ?", [ONE]);
    const started = Date.now();
    expect(await titles.titleOf(ONE, { server: null, dataDirs: [locked] })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    writer.run("ROLLBACK");
  });

  test("read again only when a file changed (its size or time)", async () => {
    const files = dataDir([{ id: ONE, preview: "Write retry docs" }]);
    let reads = 0;
    const titles = createAntigravityTitles({
      summaryRow: (path, conversation, wal) => {
        reads++;
        return antigravitySummaryRow(path, conversation, wal);
      },
    });
    const source = { server: null, dataDirs: [files.dir] };
    expect(await titles.titleOf(ONE, source)).toEqual({ title: "Write retry docs" });
    expect(await titles.titleOf(ONE, source)).toEqual({ title: "Write retry docs" });
    expect(reads).toBe(1);
    files.db.run("UPDATE conversation_summaries SET preview = ? WHERE conversation_id = ?", ["Write retry docs for fern-api", ONE]);
    expect(await titles.titleOf(ONE, source)).toEqual({ title: "Write retry docs for fern-api" });
    expect(reads).toBe(2);
  });
});

describe("what a title may be", () => {
  test("proto text escapes, single quotes and adjacent strings", () => {
    expect(antigravityPbtxtTitle('title: "Fix \\"checkout\\" retries"\n')).toBe('Fix "checkout" retries');
    expect(antigravityPbtxtTitle("title: 'It\\'s caf\\303\\251 time'")).toBe("It's café time");
    expect(antigravityPbtxtTitle('title: "caf\\xc3\\xa9 \\u00e9 \\U0001F600"')).toBe("café é 😀");
    expect(antigravityPbtxtTitle('title: "Write " "retry docs"\nother: 1')).toBe("Write retry docs");
    expect(antigravityPbtxtTitle('other: "x"\n  title: "Indented but top level"\n')).toBe("Indented but top level");
    // Only the top level: never a field inside a block, a comment or a string.
    expect(antigravityPbtxtTitle('inner {\n  title: "not this"\n}\ntitle: "this one"\n')).toBe("this one");
    expect(antigravityPbtxtTitle('inner < title: "not this" >')).toBeNull();
    expect(antigravityPbtxtTitle('# title: "a comment"\nnote: "title: \\"in a string\\""\n')).toBeNull();
    expect(antigravityPbtxtTitle('subtitle: "not this"')).toBeNull();
    expect(antigravityPbtxtTitle('title: "unterminated')).toBeNull();
    expect(antigravityPbtxtTitle("title: 42")).toBeNull();
  });

  test("control characters, line breaks and bidi controls dropped; long titles cut to the label cap", async () => {
    const server = standIn();
    server.set(ONE, { title: `Write\u0007 retry\n docs‮${"x".repeat(500)}`, summary: "   " });
    const names = await antigravityTitleLive(ONE, { address: server.address, token: TOKEN });
    expect(names?.title).toBeUndefined();
    expect(names?.label?.startsWith("Write retry docs")).toBe(true);
    expect(/[\u0000-\u001f‮]/.test(names!.label!)).toBe(false);
    expect([...new Intl.Segmenter().segment(names!.label!)].length).toBe(INBOX_SESSION_LABEL_MAX);

    const files = dataDir([], { [TWO]: 'title: "Tab\\there\\nand a bell\\a"' });
    expect(await createAntigravityTitles().titleOf(TWO, { server: null, dataDirs: [files.dir] })).toEqual({ label: "Tabhereand a bell" });
  });
});

describe("the session's name", () => {
  function namer(start: Record<string, AntigravityNames | null>) {
    const answers = { ...start };
    const clock = { t: 1_000_000 };
    const asked: string[] = [];
    const noted: [string, string | null, string | null][] = [];
    const named: [string, string | null, string | null][] = [];
    const names = createAntigravityNames({
      titleOf: async (conversation) => {
        asked.push(conversation);
        return answers[conversation] ?? null;
      },
      note: (...args) => noted.push(args),
      name: (...args) => named.push(args),
      now: () => clock.t,
      ttlMs: 20_000,
    });
    return { names, answers, clock, asked, noted, named };
  }

  test("read at most once a while per conversation; a title that changes is followed; nothing read keeps the name", async () => {
    const n = namer({ [ONE]: { title: "Retry Jitter" } });
    await n.names.refresh(ONE);
    await n.names.refresh(ONE);
    expect(n.asked).toEqual([ONE]);
    expect(n.noted).toEqual([[ONE, "", "Retry Jitter"]]);
    expect(n.named.at(-1)).toEqual([ONE, null, "Retry Jitter"]);

    // The person titles it in Antigravity mid-conversation.
    n.answers[ONE] = { label: "Add jitter to fern-api retries", title: "Retry Jitter" };
    n.clock.t += 20_000;
    await n.names.refresh(ONE);
    expect(n.noted.at(-1)).toEqual([ONE, "Add jitter to fern-api retries", "Retry Jitter"]);
    expect(n.named.at(-1)).toEqual([ONE, "Add jitter to fern-api retries", "Retry Jitter"]);

    // The server away and no files: the name stays.
    n.answers[ONE] = null;
    n.clock.t += 20_000;
    await n.names.refresh(ONE);
    expect(n.asked).toHaveLength(3);
    expect(n.noted).toHaveLength(2);
    expect(n.named.at(-1)).toEqual([ONE, "Add jitter to fern-api retries", "Retry Jitter"]);
  });

  test("a conversation with no title yet keeps nothing; two conversations get two names", async () => {
    const n = namer({ [ONE]: {}, [TWO]: { label: "Write retry docs" } });
    await Promise.all([n.names.refresh(ONE), n.names.refresh(TWO)]);
    expect(n.noted).toEqual([[TWO, "Write retry docs", ""]]);
    expect(n.named).toContainEqual([ONE, null, null]);
    expect(n.named).toContainEqual([TWO, "Write retry docs", null]);
  });
});

describe("the list read's names for a live wake-only session, and after it ends", () => {
  test("named while live (and the windows told), kept after it ends and across a restart; a polling session left alone", async () => {
    const root = scratch();
    const clock = { t: Date.UTC(2026, 11, 3, 12) };
    const live = createInboxLiveSessions({ store: InboxStore.open(join(root, "store")), serverSession: "srv", resolveRoot: async (path) => path, now: () => clock.t });
    const kept = createInboxSessionLabels(join(root, "inbox"), () => clock.t);
    const answers: Record<string, AntigravityNames> = {
      [ONE]: { label: "Add jitter to fern-api retries", title: "Retry Jitter" },
      [TWO]: { title: "Write retry docs" },
    };
    const names = createAntigravityNames({
      titleOf: async (conversation) => answers[conversation] ?? null,
      note: (session, label, title) => kept.note(session, label, title),
      name: (session, label, title) => live.nameWakeOnly(session, label, title),
      now: () => clock.t,
    });
    const read = () => inboxListSessionNames(kept, live, new Set(live.allLive().map((s) => s.session)), null);

    await live.seenWakeOnly(ONE, "antigravity", "/work/fern-api");
    await live.seenWakeOnly(TWO, "antigravity", "/work/fern-api");
    const before = live.labelVersion();
    await names.refresh(ONE);
    await names.refresh(TWO);
    expect(live.labelVersion()).toBeGreaterThan(before);
    expect(read()).toEqual({ labels: { [ONE]: "Add jitter to fern-api retries" }, titles: { [ONE]: "Retry Jitter", [TWO]: "Write retry docs" } });
    // The Agents list and the To picker read the same names from the live session.
    const listed = live.agentSessions(0).filter((s) => s.host === "antigravity");
    expect(listed.map((s) => [s.session, s.label, s.title])).toEqual([
      [ONE, "Add jitter to fern-api retries", "Retry Jitter"],
      [TWO, null, "Write retry docs"],
    ]);
    expect(live.allLive().find((s) => s.session === TWO)?.label).toBe("Write retry docs");

    // An hour with no call: it ended, and the kept names stand; a restart reads them back.
    clock.t += INBOX_WAKE_ONLY_LIVE_MS + 60_000;
    expect(live.allLive().some((s) => s.session === ONE)).toBe(false);
    expect(read().labels[ONE]).toBe("Add jitter to fern-api retries");
    expect(createInboxSessionLabels(join(root, "inbox")).titles()[TWO]).toBe("Write retry docs");

    // A session whose connection polls is named by its polls only.
    await (await live.pollStarted("ses-pi", "pi", { project_path: "/work/harbor", label: "Its own name" }))();
    live.nameWakeOnly("ses-pi", "Not this", null);
    expect(live.labels()["ses-pi"]).toBe("Its own name");
  });
});
