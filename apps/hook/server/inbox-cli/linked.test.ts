/**
 * Threads and projects by command on two real Inboxes linked both ways (the owner's rule: every Inbox feature works the
 * same on a linked computer's thread or project). Starts two Inboxes: CI runs it.
 *
 * What this catches: a command's list leaving out the other computer's threads; a change landing in the wrong store or
 * working one way only; an undo line that does not undo there; a thread delete that does not reach the other computer;
 * a command's project delete refused at the forward (a send-now write) or recorded without who and from where; and any
 * of it opening to a paired cloud agent; and an agent's `resolve_message`, `rename_thread` or `snooze_thread` with a
 * message id of a linked computer's thread answering `thread_not_found` while `send_message` reaches it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_AGENT_ROUTE } from "@plannotator/shared/inbox/agent-pairing";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../../../tests/helpers/inbox-world";
import { startInboxServer } from "../../../../packages/server/inbox";
import { inboxAgentRouteAction } from "../../../../packages/server/inbox-agent-routes";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";

type Json = Record<string, any>;

function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`laptop.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://laptop.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

/** A thread in its own project, as an agent there would make it. */
function thread(store: InboxStore, label: string): { project: string; thread: string } {
  const made = store.ensureProject({ name: label, root: `/work/${label}` });
  const sent = store.sendMessage({ project_id: made.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, subject: `${label} subject`, body: "Hello" });
  return { project: made.id, thread: sent.message.thread_id };
}

describe("threads and projects by command, on two linked computers", () => {
  const dirs: string[] = [];
  const sandboxWas = process.env.PLANNOTATOR_TEST_SANDBOX;
  beforeAll(() => {
    process.env.PLANNOTATOR_TEST_SANDBOX = "1";
  });
  afterAll(() => {
    if (sandboxWas === undefined) delete process.env.PLANNOTATOR_TEST_SANDBOX;
    else process.env.PLANNOTATOR_TEST_SANDBOX = sandboxWas;
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const scratch = (prefix: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    dirs.push(dir);
    return dir;
  };
  const start = (dataDir: string) => startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const get = async (port: number, path: string) => (await (await fetch(`${at(port)}${path}`)).json()) as Json;

  /** The command as an agent's shell runs it against the Inbox on `port`; its JSON answer. */
  const command = async (port: number, noun: string, argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand(noun, argv, {
      json: true,
      self: "plannotator",
      route: async () => localRouteFetch(port, 30_000),
      caller: () => ({ ok: true, by: { host: "codex", session: "ses-cli", name: "Codex" } }),
      out: (text) => void out.push(text),
      err: (text) => void err.push(text),
      tidyWaitMs: 0,
    });
    if (code !== 0) throw new Error(`${noun} ${argv.join(" ")}: exit ${code}: ${err.join("")}`);
    return JSON.parse(out.join("")) as Json;
  };
  const undo = (answer: Json) => (answer.undo as string).replace(/^plannotator inbox threads /, "").split(" ");

  test("a read, a change and its undo, a thread delete and a project delete, from either computer on the other's", async () => {
    const dataA = scratch("plannotator-cli-linked-a-");
    const dataB = scratch("plannotator-cli-linked-b-");
    const a = await start(dataA);
    const b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      const linked = await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) });
      expect(linked.status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const aId = (JSON.parse(readFileSync(join(dataB, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const onA = { keep: thread(a.store, "a-keep"), gone: thread(a.store, "a-gone"), old: thread(a.store, "a-old") };
      const onB = { keep: thread(b.store, "b-keep"), gone: thread(b.store, "b-gone"), old: thread(b.store, "b-old") };
      const listed = async (port: number, id: string) => ((await command(port, "threads", ["list", "--all"])).threads as Json[]).find((t) => t.id === id);
      await waitFor("B's threads on A", async () => (await listed(a.port, onB.keep.thread))?.computer, 20_000);
      await waitFor("A's threads on B", async () => (await listed(b.port, onA.keep.thread))?.computer, 20_000);

      for (const [here, far, farId, ids] of [[a, b, bId, onB], [b, a, aId, onA]] as const) {
        const name = ((await get(here.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === farId)!.name as string;
        // The read: the far thread, by '<name> on <computer>', says which computer keeps it.
        const shown = await command(here.port, "threads", ["show", `${far === b ? "b-keep" : "a-keep"} on ${name}`]);
        expect(shown.thread).toMatchObject({ id: ids.keep.thread, computer: name });

        // A change lands in the far store, and its printed undo takes it back there.
        const pinned = await command(here.port, "threads", ["pin", ids.keep.thread]);
        await waitFor("the pin there", () => far.store.pins().some((p) => p.thread_id === ids.keep.thread), 20_000);
        expect(here.store.pins().some((p) => p.thread_id === ids.keep.thread)).toBe(false);
        await command(here.port, "threads", undo(pinned));
        await waitFor("the unpin there", () => !far.store.pins().some((p) => p.thread_id === ids.keep.thread), 20_000);

        // Archive is the agent's there; unarchive brings it back.
        const archived = await command(here.port, "threads", ["archive", ids.keep.thread]);
        await waitFor("the archive there", () => far.store.message(ids.keep.thread)?.resolved_at, 20_000);
        await command(here.port, "threads", undo(archived));
        await waitFor("the unarchive there", () => far.store.message(ids.keep.thread)?.resolved_at === null, 20_000);

        // A thread delete reaches the far store; the near one never had it.
        await command(here.port, "threads", ["delete", ids.gone.thread]);
        await waitFor("the thread delete there", () => far.store.message(ids.gone.thread) === null, 20_000);

        // A project delete, a send-now write, goes from a command while that computer is online, said with who and from where.
        const deleted = await command(here.port, "projects", ["delete", ids.old.project]);
        expect(far.store.project(ids.old.project)).toBeNull();
        expect(deleted.by).toMatchObject({ host: "codex", session: "ses-cli", name: "Codex" });
        expect(typeof deleted.by.computer).toBe("string");
      }

      // The same forward refuses that send-now write from anything but a command or a press: a page of another site, a bare call.
      const kept = thread(b.store, "b-kept");
      await waitFor("B's new project on A", async () => (await get(a.port, "/api/inbox/projects?machines=1")).projects.some((p: Json) => p.id === kept.project), 20_000);
      for (const headers of [{ "Content-Type": "application/json", Origin: "https://evil.example" }, { "Content-Type": "application/json" }] as Record<string, string>[]) {
        const refused = await fetch(`${at(a.port)}/api/inbox/m/${bId}/projects/${kept.project}/delete`, { method: "POST", headers, body: JSON.stringify({ by: { name: "x" } }) });
        expect(refused.status).toBe(403);
      }
      expect(b.store.project(kept.project)).not.toBeNull();

      // A paired cloud agent reaches none of it: the agent door carries no thread route and no forward.
      const handle = async () => new Response("{}");
      const by = { host: "cloud", session: "ses_cloud" };
      for (const [method, path] of [["GET", "/api/inbox/threads?machines=1&archived=include"], ["POST", `/api/inbox/threads/${onA.keep.thread}/pin`], ["POST", `/api/inbox/m/${bId}/projects/${kept.project}/delete`]] as const) {
        await expect(inboxAgentRouteAction(handle, by, INBOX_AGENT_ROUTE, { method, path, ...(method === "POST" ? { body: {} } : {}) })).rejects.toThrow();
      }
    } finally {
      a.stop();
      b.stop();
    }
  }, 240_000);

  test("a delete by command while that computer is away is refused and kept for nothing; an agent's read and unread close and say nothing in the person's name", async () => {
    const dataA = scratch("plannotator-cli-linked-away-a-");
    const dataB = scratch("plannotator-cli-linked-away-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) })).status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const ask = (store: InboxStore, label: string) => {
        const made = store.ensureProject({ name: label, root: `/work/${label}` });
        return store.sendMessage({ project_id: made.id, author: { kind: "agent", host: "claude-code", session: `ses_${label}`, name: "Claude Code" }, thread: label, subject: label, body: "Pick one\n\n:::question\nShip it?\n- [ ] Yes\n- [ ] No\n:::" }).message.thread_id;
      };
      const onA = ask(a.store, "a-ask");
      const onB = ask(b.store, "b-ask");
      const gone = thread(b.store, "b-gone").thread;
      // Two threads the person deletes in the window while B is away: one gets a message there before B is back.
      const heldNewer = thread(b.store, "b-held-newer").thread;
      const heldPlain = thread(b.store, "b-held-plain").thread;
      await waitFor("B's threads on A", async () => JSON.stringify((await get(a.port, "/api/inbox/threads?machines=1")).sections).includes(gone), 20_000);

      // An agent's read, here and there, then its unread: the question stays open, and no line is written as the person's.
      const people = async (port: number, id: string) => ((await get(port, `/api/inbox/threads/${id}`)).thread.messages as Json[]).filter((m) => m.author.kind === "person");
      for (const [store, port, id] of [[a.store, a.port, onA], [b.store, b.port, onB]] as const) {
        const read = await command(a.port, "threads", ["read", id]);
        expect(read.by).toMatchObject({ session: "ses-cli" });
        await waitFor("the read there", () => store.message(id)?.person_read_seq != null, 20_000);
        expect((await command(port, "threads", ["show", id])).thread.questions).toBe(1);
        // Read, its open question still keeps it in Waiting on you, in the list of either computer.
        for (const listPort of [a.port, b.port]) {
          const rowIn = async () => ((await get(listPort, "/api/inbox/threads?machines=1")).sections as Json[]).flatMap((s) => (s.threads as Json[]).map((t) => ({ ...t, section: s.id }))).find((t) => t.thread_id === id);
          await waitFor("the read on the list", async () => (await rowIn())?.read_at != null, 20_000);
          expect((await rowIn())!.section).toBe("waiting");
        }
        await command(a.port, "threads", ["unread", id]);
        await waitFor("the unread there", () => store.message(id)?.person_read_seq == null, 20_000);
        expect(await people(port, id)).toEqual([]);
        expect((await command(port, "threads", ["show", id])).thread.questions).toBe(1);
      }

      // A tag on B's thread reads by its name on A's list, and a second tag of that name changes nothing.
      await command(a.port, "threads", ["tag", onB, "release"]);
      await waitFor("the tag's name on A", async () => JSON.stringify((await command(a.port, "threads", ["show", onB])).thread.tags) === '["release"]', 20_000);
      expect(await command(a.port, "threads", ["tag", onB, "Release"])).toMatchObject({ changed: false, undo: null });

      // B away: the command's delete is refused at once, and nothing is kept to delete later.
      const bPort = b.port;
      b.stop();
      const out: string[] = [];
      const err: string[] = [];
      const code = await runInboxCommand("threads", ["delete", gone], { json: false, self: "plannotator", route: async () => localRouteFetch(a.port, 30_000), caller: () => ({ ok: true, by: { host: "codex", session: "ses-cli" } }), out: (t) => void out.push(t), err: (t) => void err.push(t), tidyWaitMs: 0 });
      expect([code, out.join("")]).toEqual([1, ""]);
      expect(err.join("")).toContain("nothing was deleted and nothing waits for later");
      expect((await get(a.port, `/api/inbox/outbox?machine=${bId}`)).waiting).toEqual([]);
      // The window's own Delete while B is away is held, as before.
      await waitFor("B offline on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "offline", 30_000);
      const session = (await get(a.port, "/api/inbox/health")).serverSession;
      for (const id of [heldNewer, heldPlain]) {
        const press = await fetch(`${at(a.port)}/api/inbox/m/${bId}/threads/${id}/delete`, { method: "POST", headers: { "Content-Type": "application/json", Origin: at(a.port) }, body: JSON.stringify({ serverSession: session, idempotency_key: `window-delete-${id}` }) });
        expect(press.status).toBe(202);
      }
      const newer = b.store.sendMessage({ project_id: b.store.message(heldNewer)!.project_id, author: { kind: "agent", host: "claude-code", session: "ses_late", name: "Claude Code" }, reply_to: heldNewer, body: "Written after the Delete" }).message.id;
      // The person writes there while it is away from here; B comes back and takes what A holds for it.
      const later = b.store.sendMessage({ project_id: b.store.message(gone)!.project_id, author: { kind: "agent", host: "claude-code", session: "ses_late", name: "Claude Code" }, reply_to: gone, body: "Newer work" }).message.id;
      b = await start(dataB);
      expect(b.port).toBe(bPort);
      // Sent now or held until A sees B again: either way it lands, after anything A held for B.
      await command(a.port, "threads", ["pin", onB]);
      await waitFor("B back and its pin landed", () => b.store.pins().some((p) => p.thread_id === onB), 60_000);
      expect(b.store.message(gone)).not.toBeNull();
      expect(b.store.message(later)).not.toBeNull();
      // The held Delete took the thread with nothing newer, and kept the one written to since: it is in A's list again.
      expect(b.store.message(heldPlain)).toBeNull();
      expect(b.store.message(newer)).not.toBeNull();
      await waitFor("the kept thread on A's list", async () => JSON.stringify((await get(a.port, "/api/inbox/threads?machines=1")).sections).includes(heldNewer), 20_000);
    } finally {
      a.stop();
      b.stop();
    }
  }, 240_000);

  test("an agent's resolve_message, rename_thread and snooze_thread reach a linked computer's thread by a message id there", async () => {
    const dataA = scratch("plannotator-cli-linked-mcp-a-");
    const dataB = scratch("plannotator-cli-linked-mcp-b-");
    const a = await start(dataA);
    const b = await start(dataB);
    const client = new Client({ name: "cli-linked-mcp", version: "1.0.0" });
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) })).status).toBe(201);
      const onB = thread(b.store, "b-tides");
      // A later message of B's thread: the id an agent holds from its last read or a wake.
      const reply = b.store.sendMessage({ project_id: onB.project, author: { kind: "agent", host: "claude-code", session: "ses_b-tides", name: "Claude Code" }, reply_to: onB.thread, body: "More" }).message.id;
      await waitFor("B's thread on A", async () => JSON.stringify((await get(a.port, "/api/inbox/threads?machines=1")).sections).includes(onB.thread), 20_000);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${at(a.port)}/mcp`)));
      const call = async (name: string, args: Json) => (await client.callTool({ name, arguments: { ...(name === "snooze_thread" ? {} : { agent_session: "ses_a" }), ...args } })) as { isError?: boolean; content: { text: string }[] };

      const renamed = await call("rename_thread", { thread_id: reply, name: "Tide table" });
      expect(renamed.isError ? renamed.content[0]!.text : "ok").toBe("ok");
      expect(b.store.message(onB.thread)?.thread_name).toBe("Tide table");
      const snoozed = await call("snooze_thread", { thread_id: reply, until: new Date(Date.now() + 3_600_000).toISOString() });
      expect(snoozed.isError ? snoozed.content[0]!.text : "ok").toBe("ok");
      expect(b.store.snoozedThreads().has(onB.thread)).toBe(true);
      const resolved = await call("resolve_message", { message_id: reply });
      expect(resolved.isError ? resolved.content[0]!.text : "ok").toBe("ok");
      await waitFor("the archive on B", () => b.store.message(onB.thread)?.resolved_at, 20_000);
      // An agent's archive keeps the snooze, as it does on this computer.
      expect(b.store.snoozedThreads().has(onB.thread)).toBe(true);
      expect(a.store.message(onB.thread)).toBeNull();
    } finally {
      await client.close().catch(() => {});
      a.stop();
      b.stop();
    }
  }, 120_000);

  test("who a command's change is, on the other computer: the person's own, a shell no one can be told from, an agent refused where it cannot be recorded; a held rename never writes over a newer name or doubles a taken one", async () => {
    const dataA = scratch("plannotator-cli-linked-who-a-");
    const dataB = scratch("plannotator-cli-linked-who-b-");
    const a = await start(dataA);
    let b = await start(dataB);
    try {
      const offered = (await (await fetch(`${at(b.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
      expect((await fetch(`${at(a.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(b.port), back: at(a.port) }) })).status).toBe(201);
      const bId = (JSON.parse(readFileSync(join(dataA, "inbox", "machines.json"), "utf8")) as Json).links[0].id as string;
      const mine = thread(b.store, "b-mine");
      const shell = thread(b.store, "b-shell");
      const renamed = thread(b.store, "b-renamed");
      const taken = thread(b.store, "b-taken");
      const other = thread(b.store, "b-other");
      // A second agent in each thread an agent is removed from: the last one stays.
      for (const t of [mine, shell]) b.store.sendMessage({ project_id: t.project, author: { kind: "agent", host: "codex", session: "ses_second", name: "Codex" }, reply_to: t.thread, body: "Me too" });
      await waitFor("B's threads and marks on A", async () => {
        const known = ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.marks?.includes("command-by");
        return known && JSON.stringify((await get(a.port, "/api/inbox/threads?machines=1")).sections).includes(other.thread);
      }, 20_000);

      /** The command run on A as `by`; `older`: A's machines list says B lacks `command-by`, as an older B's would. */
      const run = async (argv: string[], by: Record<string, string | true>, older = false) => {
        const out: string[] = [];
        const err: string[] = [];
        const route = localRouteFetch(a.port, 30_000);
        const seen: typeof route = async (path, init) => {
          const answer = await route(path, init);
          if (!older || path !== "/api/inbox/machines") return answer;
          const body = (await answer.json()) as Json;
          for (const m of body.machines as Json[]) if (m.id === bId) m.marks = (m.marks as string[]).filter((mark) => mark !== "command-by");
          return Response.json(body);
        };
        const code = await runInboxCommand(argv[0]!, argv.slice(1), { json: true, self: "plannotator", route: async () => seen, caller: () => ({ ok: true, by }), out: (t) => void out.push(t), err: (t) => void err.push(t), tidyWaitMs: 0 });
        return { code, stdout: out.join(""), stderr: err.join("") };
      };
      const codex = { host: "codex", session: "ses-cli", name: "Codex" };
      const done = async (argv: string[], by: Record<string, string | true>, older = false) => {
        const r = await run(argv, by, older);
        expect([r.code, r.stderr]).toEqual([0, ""]);
        return r;
      };
      const removal = (id: string) => (b.store.message(id)?.removed ?? []).at(-1);

      // An older B: an agent's removal and Priority add are refused, nothing written there; the person's own goes, as theirs.
      for (const argv of [["threads", "remove-agent", mine.thread, "ses_b-mine"], ["threads", "priority", mine.thread]]) {
        const refused = await run(argv, codex, true);
        expect([refused.code, refused.stdout]).toEqual([1, ""]);
        expect(JSON.parse(refused.stderr).error.code).toBe("update_needed");
      }
      expect(removal(mine.thread)).toBeUndefined();
      expect(b.store.priorities().threads.some((e) => e.thread_id === mine.thread)).toBe(false);
      await done(["threads", "remove-agent", mine.thread, "ses_b-mine"], { person: true }, true);
      await done(["threads", "priority", mine.thread], { person: true }, true);
      await waitFor("the person's removal on B", () => removal(mine.thread), 20_000);
      expect(removal(mine.thread)!.by).toBeUndefined();
      await waitFor("the person's Priority on B", () => b.store.priorities().threads.find((e) => e.thread_id === mine.thread), 20_000);
      expect(b.store.priorities().threads.find((e) => e.thread_id === mine.thread)!.by).toBeUndefined();

      // A shell no one can be told from: recorded as that, with the computer it ran on, never as the person.
      await done(["threads", "remove-agent", shell.thread, "ses_b-shell"], { terminal: true });
      await waitFor("the shell's removal on B", () => removal(shell.thread), 20_000);
      expect(removal(shell.thread)!.by).toMatchObject({ terminal: true });
      expect(typeof removal(shell.thread)!.by!.computer).toBe("string");

      // B away: a rename waits; meanwhile the person renames the thread there, and gives another project the name asked for.
      b.stop();
      await waitFor("B offline on A", async () => ((await get(a.port, "/api/inbox/machines")).machines as Json[]).find((m) => m.id === bId)?.state === "offline", 30_000);
      const heldThread = await done(["threads", "rename", renamed.thread, "From", "A"], codex);
      expect(JSON.parse(heldThread.stdout).waiting_for).toBeTruthy();
      const heldProject = await done(["projects", "rename", taken.project, "Shared"], codex);
      expect(JSON.parse(heldProject.stdout).waiting_for).toBeTruthy();
      b.store.renameThread(renamed.thread, "Typed on B");
      b.store.renameProject(other.project, "Shared");
      b = await start(dataB);
      const notices = async () => ((await get(a.port, `/api/inbox/outbox?machine=${bId}`)).notices as Json[]).filter((n) => n.state === "refused");
      await waitFor("both held renames settled", async () => (await notices()).length >= 2, 60_000);
      expect((await notices()).map((n) => (n.answer as Json).code).sort()).toEqual(["name_taken", "renamed_since"]);
      expect(b.store.message(renamed.thread)!.thread_name).toBe("Typed on B");
      expect(b.store.project(taken.project)!.display_name).toBeUndefined();
    } finally {
      a.stop();
      b.stop();
    }
  }, 240_000);
});
