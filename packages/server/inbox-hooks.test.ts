/**
 * Inbox hooks (inbox-hooks.ts): what the store's lines hand to the commands and URLs in hooks.json.
 *
 * What this catches: an event fired twice for one change (a rewrite of a sent question or an archived root read as
 * a new Send or a new Archive), or never (an answer, a Done, an Unarchive missed); an event before the person's Send
 * (a pick still in its draft); a URL hook following a redirect with the body and its signature, or a wrong
 * signature; a command that gets no event on stdin, runs out of order or is never ended; hooks.json changes needing a
 * restart; and a session's end not reported for the threads it was answering in.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxHooks, inboxHookSignature, parseInboxHooks, postInboxHook, type InboxHookEvent } from "./inbox-hooks";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

function world(hooksJson: unknown = { hooks: [{ on: ["*"], url: "https://hooks.example.test/in" }] }, extra: { presentSessions?: () => readonly string[] } = {}) {
  const dir = scratch("plannotator-hooks-");
  let clock = Date.parse("2026-12-01T09:00:00Z");
  const store = InboxStore.open(join(dir, "inbox"), { now: () => new Date((clock += 1_000)) });
  writeFileSync(join(dir, "hooks.json"), JSON.stringify(hooksJson));
  const posted: { url: string; headers: Record<string, string>; body: string; event: InboxHookEvent }[] = [];
  const fetchStub = (async (url: string, init: RequestInit) => {
    const body = String(init.body);
    posted.push({ url, headers: init.headers as Record<string, string>, body, event: JSON.parse(body) });
    return new Response("ok", { status: 200 });
  }) as unknown as typeof fetch;
  const logged: string[] = [];
  const hooks = createInboxHooks({
    store,
    dataDir: dir,
    machine: () => ({ id: "ibx_here", name: "laptop" }),
    threadUrl: (id) => `http://localhost:19432/#thread=${id}`,
    fetch: fetchStub,
    log: (line) => logged.push(line),
    retryMs: [1, 1, 1],
    ...extra,
  });
  const project = store.ensureProject({ name: "billing", root: join(dir, "billing") });
  const agent = { kind: "agent" as const, host: "claude-code", session: "ses_1", name: "Claude" };
  let keys = 0;
  const send = (body: string, where: { thread?: string; reply_to?: string } = {}) =>
    store.sendMessage({ project_id: project.id, author: agent, body, idempotency_key: `k${keys++}`, ...(where.reply_to ? { reply_to: where.reply_to } : { thread: where.thread ?? `t${keys}` }) }).message;
  const events = async () => {
    await hooks.idle();
    return posted.map((p) => p.event.event);
  };
  return { dir, store, hooks, project, send, posted, logged, events, key: () => `k${keys++}`, tick: (ms: number) => (clock += ms) };
}

describe("events from the store's lines", () => {
  test("a thread's life: each change fires once, an answer only once it is sent, a rewrite of the same state never", async () => {
    const w = world();
    try {
      const root = w.send("Migration plan.\n\n:::question\nWhich table first?\n\n- [ ] users\n- [ ] invoices\n:::", { thread: "migration" });
      expect(await w.events()).toEqual(["thread.created", "message.received"]);
      const created = w.posted[0]!.event;
      expect(created).toMatchObject({ v: 1, event: "thread.created", thread_id: root.thread_id, message_id: root.id, machine: { id: "ibx_here", name: "laptop" }, project: { id: w.project.id, name: "billing" }, url: `http://localhost:19432/#thread=${root.thread_id}`, author: { kind: "agent", host: "claude-code", session: "ses_1", name: "Claude" } });
      expect(created.id).toBe(`${created.seq}:thread.created:${root.id}`);
      expect(w.posted[1]!.event.data).toMatchObject({ body: root.body, thread_subject: "migration" });

      // Picked: still the person's draft, nothing fires. Sent: once, with the answer.
      const q = w.store.questionsOf(root.id)[0]!;
      w.store.savePicks(root.id, [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["invoices"] } }]);
      expect(await w.events()).toHaveLength(2);
      const picked = w.store.questionsOf(root.id)[0]!;
      w.store.sendReply(root.id, { questions: [{ key: picked.key, revision: picked.revision }], idempotency_key: w.key() });
      const afterSend = await w.events();
      expect(afterSend.slice(2).sort()).toEqual(["message.received", "question.answered"]);
      const answered = w.posted.find((p) => p.event.event === "question.answered")!.event;
      expect(answered).toMatchObject({ message_id: root.id, author: { kind: "person" }, data: { key: q.key, prompt: "Which table first?", answer: { selected: ["invoices"] } } });
      expect(w.posted.find((p) => p.event.event === "message.received" && p.event.author?.kind === "person")).toBeDefined();
      // Mark read rewrites the thread's records: no event comes of it.
      w.store.markRead(root.thread_id, true);
      expect(await w.events()).toHaveLength(afterSend.length);

      // Archive, archive again (nothing changes), rename while archived, Unarchive: one event each way.
      w.store.resolveThread(root.id, true, "person");
      w.store.resolveThread(root.id, true, "person");
      w.store.renameThread(root.thread_id, "Billing migration");
      w.store.resolveThread(root.id, false, "person");
      const tail = (await w.events()).slice(afterSend.length);
      expect(tail).toEqual(["thread.archived", "thread.unarchived"]);
      expect(w.posted.at(-1)!.event.data).toEqual({ subject: "Billing migration" });
    } finally {
      w.hooks.stop();
    }
  });

  test("an action item: Done fires once the reply carrying it is written, not while its Undo window runs", async () => {
    const w = world({ hooks: [{ on: ["action.done"], url: "https://hooks.example.test/done" }] });
    try {
      const root = w.send("Release built.\n\n:::action\nApprove the production deploy\n:::", { thread: "release" });
      const action = w.store.questionsOf(root.id).find((q) => q.kind === "action")!;
      w.store.markAction(root.id, action.key, { outcome: "done", note: "Approved." });
      expect(await w.events()).toEqual([]);
      w.tick(60_000);
      expect(w.store.settleActions(10_000)).toHaveLength(1);
      expect(await w.events()).toEqual(["action.done"]);
      expect(w.posted[0]!.event).toMatchObject({ author: { kind: "person" }, data: { prompt: "Approve the production deploy", outcome: "done", note: "Approved.", by: "person" } });
      expect(w.posted[0]!.url).toBe("https://hooks.example.test/done");
    } finally {
      w.hooks.stop();
    }
  });

  test("hooks.json is read again when it changes; a bad entry is reported and skipped; no file, no event", async () => {
    const w = world({ hooks: [{ on: ["thread.archived"], url: "https://a.example.test/" }, { on: ["nope"], url: "https://b.example.test/" }, { on: ["*"], url: "ftp://c.example.test/" }] });
    try {
      w.send("One");
      expect(await w.events()).toEqual([]);
      expect(w.logged.join("\n")).toContain("unknown event nope");
      expect(w.logged.join("\n")).toContain("not an http(s) address");
      writeFileSync(join(w.dir, "hooks.json"), JSON.stringify({ hooks: [{ on: ["message.received"], url: "https://a.example.test/v2" }] }));
      w.tick(1);
      await Bun.sleep(300);
      w.send("Two");
      expect(await w.events()).toEqual(["message.received"]);
      rmSync(join(w.dir, "hooks.json"));
      await Bun.sleep(300);
      w.send("Three");
      expect(await w.events()).toHaveLength(1);
    } finally {
      w.hooks.stop();
    }
  });

  test("session.ended: one event per open thread the session was the one to answer in, once", async () => {
    let present: string[] = ["ses_1"];
    const w = world({ hooks: [{ on: ["session.ended"], url: "https://hooks.example.test/s" }] }, { presentSessions: () => present });
    try {
      const open = w.send("Working on it.", { thread: "open one" });
      const archived = w.send("Done.", { thread: "archived one" });
      w.store.resolveThread(archived.id, true, "person");
      w.hooks.lookAtSessions();
      present = [];
      w.hooks.lookAtSessions();
      w.hooks.lookAtSessions();
      expect(await w.events()).toEqual(["session.ended"]);
      expect(w.posted[0]!.event).toMatchObject({ thread_id: open.thread_id, data: { session: "ses_1", host: "claude-code", thread_subject: "open one" } });
    } finally {
      w.hooks.stop();
    }
  });
});

describe("sinks", () => {
  test("parseInboxHooks takes a command or an http(s) url, and names what it skips", () => {
    const parsed = parseInboxHooks(JSON.stringify({ hooks: [{ on: ["*"], command: "notify-send hi" }, { on: ["thread.created"], url: "https://x.test/h", secret_env: "HOOK_SECRET" }, { on: ["thread.created"] }] }));
    expect(parsed.hooks).toEqual([{ on: ["*"], command: "notify-send hi" }, { on: ["thread.created"], url: "https://x.test/h", secret_env: "HOOK_SECRET" }]);
    expect(parsed.problems).toEqual(['hook 3: needs a "command" or a "url"']);
    expect(parseInboxHooks("{").problems).toEqual(["not valid JSON"]);
  });

  test("a URL gets the signed body, is tried again on a server error, never follows a redirect", async () => {
    const elsewhere: string[] = [];
    const other = Bun.serve({ port: 0, fetch: (req) => (elsewhere.push(req.url), new Response("taken")) });
    let calls = 0;
    const seen: { headers: Headers; body: string }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        calls += 1;
        seen.push({ headers: req.headers, body: await req.text() });
        if (new URL(req.url).pathname === "/moved") return Response.redirect(`http://127.0.0.1:${other.port}/stolen`, 307);
        if (new URL(req.url).pathname === "/bad") return new Response("no", { status: 400 });
        return calls < 3 ? new Response("busy", { status: 503 }) : new Response("ok");
      },
    });
    try {
      const event = { v: 1, id: "7:thread.created:m1", event: "thread.created", seq: 7, at: "2026-12-01T09:00:00Z", machine: { id: null, name: "laptop" }, project: null, thread_id: "m1", url: null, data: {} } as InboxHookEvent;
      const body = JSON.stringify(event);
      const env = { HOOK_SECRET: "s3cret" };
      const ok = await postInboxHook({ url: `http://127.0.0.1:${server.port}/in`, secret_env: "HOOK_SECRET" }, event, body, { retryMs: [1, 1, 1], env });
      expect(ok).toEqual({ ok: true, status: 200, tries: 3 });
      expect(seen[2]!.body).toBe(body);
      expect(seen[2]!.headers.get("x-plannotator-signature")).toBe(inboxHookSignature("s3cret", body));
      expect(inboxHookSignature("s3cret", body)).toMatch(/^sha256=[0-9a-f]{64}$/);
      expect(seen[2]!.headers.get("x-plannotator-event")).toBe("thread.created");
      expect(seen[2]!.headers.get("x-plannotator-delivery")).toBe("7:thread.created:m1");

      calls = 0;
      expect(await postInboxHook({ url: `http://127.0.0.1:${server.port}/bad` }, event, body, { retryMs: [1, 1, 1], env })).toEqual({ ok: false, status: 400, tries: 1 });
      expect(await postInboxHook({ url: `http://127.0.0.1:${server.port}/moved` }, event, body, { retryMs: [1, 1, 1], env })).toEqual({ ok: false, status: 307, tries: 1 });
      expect(elsewhere).toEqual([]);
      // No secret named: no signature header.
      expect(seen.at(-1)!.headers.get("x-plannotator-signature")).toBeNull();
    } finally {
      server.stop(true);
      other.stop(true);
    }
  });

  test.skipIf(process.platform === "win32")("a command reads each event on stdin with PLANNOTATOR_EVENT, in order; one past the time limit is ended", async () => {
    const out = join(scratch("plannotator-hooks-out-"), "events.log");
    const w = world({ hooks: [{ on: ["message.received", "thread.archived"], command: `sleep 0.05; printf '%s ' "$PLANNOTATOR_EVENT" >> '${out}'; cat >> '${out}'; echo >> '${out}'` }] });
    try {
      const a = w.send("First", { thread: "a" });
      w.send("Second", { reply_to: a.id });
      w.store.resolveThread(a.id, true, "person");
      await w.hooks.idle();
      const lines = readFileSync(out, "utf8").trim().split("\n");
      expect(lines.map((line) => line.split(" ")[0])).toEqual(["message.received", "message.received", "thread.archived"]);
      expect(JSON.parse(lines[0]!.slice(lines[0]!.indexOf(" ") + 1))).toMatchObject({ event: "message.received", data: { body: "First" } });
      expect(JSON.parse(lines[1]!.slice(lines[1]!.indexOf(" ") + 1))).toMatchObject({ data: { body: "Second" } });
    } finally {
      w.hooks.stop();
    }
    const dir = scratch("plannotator-hooks-slow-");
    const store = InboxStore.open(join(dir, "inbox"));
    writeFileSync(join(dir, "hooks.json"), JSON.stringify({ hooks: [{ on: ["*"], command: "sleep 30" }] }));
    const logged: string[] = [];
    const hooks = createInboxHooks({ store, dataDir: dir, machine: () => ({ id: null, name: "x" }), log: (line) => logged.push(line), timeoutMs: 200 });
    try {
      const project = store.ensureProject({ name: "p", root: join(dir, "p") });
      const started = Date.now();
      store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "s", name: null }, body: "Hi", thread: "t" });
      await hooks.idle();
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(logged.join("\n")).toContain("was ended");
    } finally {
      hooks.stop();
    }
  });
});
