/**
 * The Inbox assistant (inbox-assistant-router.ts, inbox-assistant-wire.ts, inbox-assistant-routes.ts): the person's
 * words reach the place the assistant picked exactly as written, whatever the assistant does; a failed, slow or wrong
 * pick never loses the message; and with the switch off nothing of it answers. No agent runs: the start is a stand-in.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { listInboxDrafts, saveInboxDraft } from "@plannotator/shared/inbox/drafts";
import { receiveInboxUpload, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { thereInThread } from "./inbox-sessions";
import { parseAssistantCommand, runInboxAssistantCommand } from "../../apps/hook/server/inbox-assistant-command";
import { createInboxAssistant, type InboxAssistantContext, type InboxAssistantDeps } from "./inbox-assistant-router";
import { assistantRoute } from "./inbox-assistant-routes";
import { ASSISTANT_WAITING_HOST, wireInboxAssistant } from "./inbox-assistant-wire";

/** Odd whitespace, markdown, a fence like the prompt's own, tabs, CRLF and non-Latin text, between two real words. */
const ODD = "Fix the **flaky** test\n\n```ts\n  const a =\t1;  \n```\n~~~~~\n\r\n- [ ] ledger · 中文 😀\n   trailing spaces   \n\n\nend";

const context: InboxAssistantContext = {
  sessions: [{ session: "ses-harbor", host: "claude-code", name: "Claude Code", project: "harbor", busy: false }],
  agents: [{ agent: "codex", name: "Codex" }],
  projects: [{ id: "prj_harbor", name: "harbor", root: "/w/harbor" }],
  threads: [],
};

/** The one-time initiation already finished in this data folder (as after its `--done`). */
const initiatedIn = (dataDir: string) => {
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "assistant.json"), JSON.stringify({ on: false, agent: null, looked_at: "2026-12-01T00:00:00.000Z" }));
};

/** `initiated: false`: a fresh install, where turning it on starts the one-time initiation. */
function world(over: Partial<InboxAssistantDeps> = {}, { initiated = true }: { initiated?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-assistant-"));
  if (initiated) initiatedIn(dataDir);
  const calls = { started: [] as string[], stopped: [] as string[], woken: [] as string[], newThread: [] as Parameters<InboxAssistantDeps["newThread"]>[0][], intoThread: [] as Parameters<InboxAssistantDeps["intoThread"]>[0][], waiting: [] as Parameters<InboxAssistantDeps["waiting"]>[0][] };
  const deps: InboxAssistantDeps = {
    dataDir,
    on: () => true,
    context: async () => context,
    start: async ({ promptText }) => {
      calls.started.push(promptText);
      return { ok: true, launchId: `lch_${calls.started.length}`, session: `run-${calls.started.length}`, deliveredFirstTurn: false };
    },
    stop: (id) => void calls.stopped.push(id),
    wake: (session) => void calls.woken.push(session),
    newThread: async (input) => (calls.newThread.push(input), { thread_id: "thr_new" }),
    intoThread: (input) => (calls.intoThread.push(input), { thread_id: input.thread_id }),
    waiting: async (input) => (calls.waiting.push(input), { thread_id: "thr_waiting" }),
    ...over,
  };
  const assistant = createInboxAssistant(deps);
  assistant.save({ on: true, agent: "claude-code" });
  return { assistant, calls, dataDir, deps };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const ticketOf = (prompt: string) => /assistant (ast_[A-Z0-9]+)/.exec(prompt)![1]!;

describe("Inbox assistant", () => {
  test("turning it on makes the notes, CLAUDE.md a link to AGENTS.md, and starts one look around", async () => {
    const { calls, dataDir } = world({}, { initiated: false });
    await settled();
    const ws = join(dataDir, "inbox", "router-workspace");
    expect(readFileSync(join(ws, "AGENTS.md"), "utf8")).toContain("Inbox assistant notes");
    expect(lstatSync(join(ws, "CLAUDE.md")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(ws, "CLAUDE.md"))).toBe("AGENTS.md");
    expect(calls.started).toHaveLength(1);
    expect(calls.started[0]).toContain("--done");
  });

  test("a pick of a running session gets the person's words exactly, and nothing the assistant could add", async () => {
    const { assistant, calls } = world();
    const { ticket } = assistant.route({ text: ODD });
    await settled();
    expect(calls.started.at(-1)).toContain(ODD);
    const answer = await assistant.decide({ ticket, session: "ses-harbor", why: "It owns the harbor tests", body: "INJECTED", text: "INJECTED" });
    expect(answer.placed).toBe(true);
    expect(calls.newThread).toHaveLength(1);
    expect(calls.newThread[0]!.text).toBe(ODD);
    expect(calls.newThread[0]!.to).toEqual({ host: "claude-code", session: "ses-harbor" });
    expect(calls.newThread[0]!.routed).toEqual({ why: "It owns the harbor tests", placed: true });
    // Its run is stopped once it decided; a second decision on the same ticket places nothing.
    expect(calls.stopped).toContain(`lch_${calls.started.length}`);
    await expect(assistant.decide({ ticket, thread: "thr_x", why: "again" })).rejects.toThrow();
    expect(calls.intoThread).toHaveLength(0);
  });

  test("a pick of a new agent in a project, by name, and of an existing thread, carry the same words", async () => {
    const { assistant, calls } = world();
    const a = assistant.route({ text: ODD });
    await assistant.decide({ ticket: a.ticket, agent: "codex", project: "harbor", why: "new work" });
    expect(calls.newThread[0]!.to).toEqual({ launch: { agent: "codex", project_id: "prj_harbor" } });
    expect(calls.newThread[0]!.text).toBe(ODD);
    const b = assistant.route({ text: ODD });
    await assistant.decide({ ticket: b.ticket, thread: "thr_old", why: "same bug" });
    expect(calls.intoThread[0]).toMatchObject({ thread_id: "thr_old", text: ODD });
  });

  test("a pick that is not there, a failed place, a failed start or no answer all leave the message waiting for the person", async () => {
    const wrong = world();
    const one = wrong.assistant.route({ text: ODD });
    const answer = await wrong.assistant.decide({ ticket: one.ticket, session: "ses-gone", why: "guess" });
    expect(answer.placed).toBe(false);
    expect(wrong.calls.waiting[0]!.text).toBe(ODD);
    expect(wrong.calls.waiting[0]!.routed.placed).toBe(false);

    const broken = world({ intoThread: () => { throw new Error("thread_resolved"); } });
    const two = broken.assistant.route({ text: ODD });
    await broken.assistant.decide({ ticket: two.ticket, thread: "thr_done", why: "x" });
    expect(broken.calls.waiting[0]!.routed.why).toContain("thread_resolved");

    const noStart = world({ start: async () => ({ ok: false, code: "agent_unavailable", error: "Codex is not installed" }) });
    noStart.assistant.route({ text: ODD });
    await settled();
    expect(noStart.calls.waiting.map((w) => w.text)).toEqual([ODD]);
    expect(noStart.assistant.pendingTickets()).toEqual([]);

    const slow = world({ timeoutMs: 10 });
    slow.assistant.route({ text: ODD });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(slow.calls.waiting.map((w) => w.routed.why)).toEqual(["The assistant did not answer in time."]);
  });

  test("the time runs from the Send: a start that never answers still goes to the person in time", async () => {
    const hung = world({ timeoutMs: 15 });
    // The look around's start answered; every start after it hangs.
    await settled();
    hung.deps.start = () => new Promise(() => {});
    hung.assistant.route({ text: ODD });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hung.calls.waiting.map((w) => [w.text, w.routed.why])).toEqual([[ODD, "The assistant did not answer in time."]]);
    expect(hung.assistant.pendingTickets()).toEqual([]);
  });

  test("the same Send twice (a double press, a retry) is one message: one ticket, one run, one delivery", async () => {
    const { assistant, calls } = world();
    await settled();
    const runs = calls.started.length;
    const a = assistant.route({ text: ODD, send_key: "snd_1" });
    const b = assistant.route({ text: ODD, send_key: "snd_1" });
    expect(b.ticket).toBe(a.ticket);
    await settled();
    expect(calls.started.length).toBe(runs + 1);
    await assistant.decide({ ticket: a.ticket, session: "ses-harbor", why: "x" });
    // Retried after it was placed: still that message, nothing new.
    expect(assistant.route({ text: ODD, send_key: "snd_1" }).ticket).toBe(a.ticket);
    await settled();
    expect(calls.started.length).toBe(runs + 1);
    expect(calls.newThread).toHaveLength(1);
  });

  test("two decisions at once deliver once, and the second is told the truth", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const w = world();
    const { ticket } = w.assistant.route({ text: ODD });
    // The --session decision waits on the Inbox's read; the --thread one comes meanwhile.
    w.deps.context = async () => (await gate, context);
    const first = w.assistant.decide({ ticket, session: "ses-harbor", why: "one" });
    await expect(w.assistant.decide({ ticket, thread: "thr_x", why: "two" })).rejects.toMatchObject({ code: "conflict" });
    release();
    expect((await first).placed).toBe(true);
    expect(w.calls.newThread).toHaveLength(1);
    expect(w.calls.intoThread).toHaveLength(0);
    // A decision after it was placed hears that it was.
    await expect(w.assistant.decide({ ticket, thread: "thr_x", why: "late" })).rejects.toThrow(/already placed/);
  });

  test("the timeout never fires while a decision is being written", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const w = world({ timeoutMs: 20 });
    const { ticket } = w.assistant.route({ text: ODD });
    w.deps.context = async () => (await gate, context);
    const decided = w.assistant.decide({ ticket, session: "ses-harbor", why: "one" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    expect(await decided).toMatchObject({ placed: true, text: "Placed. You are done." });
    expect(w.calls.waiting).toHaveLength(0);
  });

  test("a project name two projects share is refused naming both ids; the message still waits for a decision", async () => {
    const two = { ...context, projects: [{ id: "prj_a", name: "web", root: "/w/a/web" }, { id: "prj_b", name: "web", root: "/w/b/web" }] };
    const w = world({ context: async () => two });
    const { ticket } = w.assistant.route({ text: ODD });
    const refused = w.assistant.decide({ ticket, agent: "codex", project: "web", why: "x" });
    await expect(refused).rejects.toThrow(/prj_a.*prj_b/);
    expect(w.calls.waiting).toHaveLength(0);
    expect((await w.assistant.decide({ ticket, agent: "codex", project: "prj_b", why: "x" })).placed).toBe(true);
    expect(w.calls.newThread[0]!.to).toEqual({ launch: { agent: "codex", project_id: "prj_b" } });
  });

  test("the message stays on disk until it is written, and leaves the file once it is", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const w = world({ newThread: async (input) => (await gate, w.calls.newThread.push(input), { thread_id: "thr_new" }) });
    const file = join(w.dataDir, "inbox", "assistant-pending.json");
    const { ticket } = w.assistant.route({ text: ODD });
    const decided = w.assistant.decide({ ticket, session: "ses-harbor", why: "x" });
    await settled();
    expect(JSON.parse(readFileSync(file, "utf8")).map((p: { ticket: string }) => p.ticket)).toEqual([ticket]);
    release();
    await decided;
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  });

  test("a pending file that is not a list neither stops the Inbox nor is lost: it is kept aside", () => {
    for (const bad of ["null", "{}", "not json"]) {
      const w = world();
      const file = join(w.dataDir, "inbox", "assistant-pending.json");
      writeFileSync(file, bad);
      const lines: string[] = [];
      const again = createInboxAssistant({ ...w.deps, log: (line) => void lines.push(line) });
      expect(again.pendingTickets()).toEqual([]);
      const aside = readdirSync(join(w.dataDir, "inbox")).filter((name) => name.startsWith("assistant-pending.json.unread-"));
      expect(aside).toHaveLength(1);
      expect(readFileSync(join(w.dataDir, "inbox", aside[0]!), "utf8")).toBe(bad);
      expect(lines.join("\n")).toContain(aside[0]!);
    }
  });

  test("Settings hears why a look around could not run, instead of looking around for ever", async () => {
    const w = world({ start: async () => ({ ok: false, code: "untrusted", error: "/w/scratch/inbox-assistant isn't a trusted folder yet." }) }, { initiated: false });
    expect(w.assistant.state()).toMatchObject({ looking: true });
    await settled();
    expect(w.assistant.state()).toMatchObject({ looking: false, look_error: "/w/scratch/inbox-assistant isn't a trusted folder yet." });
  });

  test("the command exits non-zero when the pick did not work", async () => {
    const answer = (body: unknown) => async () => Response.json(body);
    const said: string[] = [];
    const run = (body: unknown) => runInboxAssistantCommand(["ast_1", "--session", "s", "--why", "x"], { ensureRunning: async () => { throw new Error("unused"); }, on: () => true, fetchRoute: answer(body), out: (t) => void said.push(t), err: () => {} });
    expect(await run({ text: "That did not work (session s is not running). The message waits for the person in its own thread.", placed: false })).toBe(1);
    expect(said.at(-1)).toContain("did not work");
    expect(await run({ text: "Placed. You are done.", placed: true })).toBe(0);
  });

  test("a message still waiting when the Inbox stops goes to the person at the next start", async () => {
    const first = world({ start: () => new Promise(() => {}) });
    first.assistant.route({ text: ODD });
    const again = createInboxAssistant({ ...first.deps, waiting: async (input) => (first.calls.waiting.push(input), { thread_id: "thr_w" }) });
    again.recover();
    await settled();
    expect(first.calls.waiting.map((w) => w.text)).toEqual([ODD]);
    expect(again.pendingTickets()).toEqual([]);
  });

  test("off: every route answers 404 and the command refuses before anything", async () => {
    const { assistant } = world();
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    for (const [method, path] of [["GET", "/api/inbox/assistant"], ["POST", "/api/inbox/assistant/send"], ["POST", "/api/inbox/assistant/decide"]] as const) {
      const res = await assistantRoute(new Request(`http://127.0.0.1${path}`, { method }), path, { assistant, on: () => false, serverSession: "s", json, readBody: async () => ({}), fromDeviceDoor: false });
      expect(res!.status).toBe(404);
    }
    expect(parseAssistantCommand(["ast_1", "--session", "a", "--thread", "b", "--why", "x"]).ok).toBe(false);
  });
});

describe("Inbox assistant, written to a real store", () => {
  const stage = () => {
    const dataDir = mkdtempSync(join(tmpdir(), "inbox-assistant-store-"));
    const store = InboxStore.open(dataDir);
    const project = store.ensureProject({ name: "harbor", root: "/w/harbor" });
    initiatedIn(dataDir);
    return { dataDir, store, project };
  };
  const wired = (s: ReturnType<typeof stage>, over: Partial<Parameters<typeof wireInboxAssistant>[0]> = {}) =>
    wireInboxAssistant({
      dataDir: s.dataDir,
      on: () => true,
      store: s.store,
      compose: { sessionsModel: () => [], startRouted: async () => ({ thread_id: "unused", replayed: false }) },
      launch: { composeBlock: async () => undefined, startEphemeral: async () => ({ ok: true, launchId: "lch_x", session: "run-x", host: "claude-code", deliveredFirstTurn: true }), stopEphemeral: async () => {} },
      resolveProject: async () => s.project,
      wake: () => {},
      reaches: () => true,
      ...over,
    });
  const upload = async (s: ReturnType<typeof stage>, name: string, text: string) =>
    (await receiveInboxUpload(s.store.dir, name, new Blob([text]).stream(), { at: new Date().toISOString() })).upload_id;

  test("files sent with it arrive with the words, and the draft goes only once the Inbox holds the message", async () => {
    const s = stage();
    const asked = s.store.sendMessage({ project_id: s.project.id, author: { kind: "agent", host: "claude-code", session: "ses-1" }, body: "Which log?" }).message;
    const assistant = wired(s);
    assistant.save({ on: true, agent: "claude-code" });
    const log = await upload(s, "pasted-text-1.txt", "a long pasted log");
    const draftId = inboxId("drf");
    saveInboxDraft(s.store.dir, draftId, { body: "why does this fail?", to: null, project: null, files: [log], base: null });
    const { ticket } = assistant.route({ text: "why does this fail?", uploads: [log], send_key: "snd_a", draft_id: draftId });
    // On disk, files and all, before the draft goes.
    expect(JSON.parse(readFileSync(join(s.dataDir, "inbox", "assistant-pending.json"), "utf8"))[0]).toMatchObject({ ticket, uploads: [log] });
    expect(listInboxDrafts(s.store.dir).map((d) => d.id)).not.toContain(draftId);
    await settled();
    expect((await assistant.decide({ ticket, thread: asked.thread_id, why: "Same bug" })).placed).toBe(true);
    const reply = s.store.thread(asked.thread_id)!.messages.at(-1)!;
    expect(reply.body).toBe("why does this fail?");
    expect(reply.attachments?.map((a) => a.name)).toEqual(["pasted-text-1.txt"]);

    // And when it cannot be placed, the files wait for the person with the words.
    const shot = await upload(s, "screen.png", "png bytes");
    const two = assistant.route({ text: "", uploads: [shot], send_key: "snd_b" });
    await settled();
    const kept = await assistant.decide({ ticket: two.ticket, session: "nobody", why: "guess" });
    expect(s.store.thread(kept.thread_id!)!.messages[0]!.attachments?.map((a) => a.name)).toEqual(["screen.png"]);
  });

  test("a thread whose agent has ended is not a place: the message waits for the person, and the assistant is told", async () => {
    const s = stage();
    const asked = s.store.sendMessage({ project_id: s.project.id, author: { kind: "agent", host: "claude-code", session: "ses-gone" }, body: "Which branch?" }).message;
    const assistant = wired(s, { reaches: (_thread, session) => session !== "ses-gone" });
    assistant.save({ on: true, agent: "claude-code" });
    const { ticket } = assistant.route({ text: ODD });
    await settled();
    const answer = await assistant.decide({ ticket, thread: asked.thread_id, why: "Same bug" });
    expect(answer.placed).toBe(false);
    expect(s.store.thread(asked.thread_id)!.messages).toHaveLength(1);
    expect(s.store.thread(answer.thread_id!)!.messages[0]!.body).toBe(ODD.trim());
  });

  test("the assistant is shown no background run (itself, another of its runs, a Super Thread reader) as a place", async () => {
    const s = stage();
    const prompts: string[] = [];
    const sessions = [{ project: { id: s.project.id, name: "harbor", root: "/w/harbor" }, sessions: [{ session: "ses-person", host: "claude-code", busy: false }, { session: "run-reader", host: "claude-code", busy: true }] }];
    const assistant = wired(s, {
      compose: { sessionsModel: () => sessions as never, startRouted: async () => ({ thread_id: "unused", replayed: false }) },
      launch: {
        composeBlock: async () => undefined,
        startEphemeral: async (input) => (prompts.push(input.promptText), { ok: true, launchId: "lch_x", session: "run-x", host: "claude-code", deliveredFirstTurn: true }),
        stopEphemeral: async () => {},
        ephemeralSessions: () => new Set(["run-reader"]),
      },
    });
    assistant.save({ on: true, agent: "claude-code" });
    const { ticket } = assistant.route({ text: ODD });
    await settled();
    expect(prompts.at(-1)).toContain("ses-person");
    expect(prompts.at(-1)).not.toContain("run-reader");
    expect((await assistant.decide({ ticket, session: "run-reader", why: "x" })).placed).toBe(false);
  });

  test("into an existing thread: the reply's body is the person's words, with the assistant's line beside it", async () => {
    const s = stage();
    const asked = s.store.sendMessage({ project_id: s.project.id, author: { kind: "agent", host: "claude-code", session: "ses-1" }, body: "Which branch?" }).message;
    const assistant = wired(s);
    assistant.save({ on: true, agent: "claude-code" });
    const { ticket } = assistant.route({ text: ODD });
    await settled();
    const answer = await assistant.decide({ ticket, thread: asked.thread_id, why: "Same bug" });
    expect(answer.placed).toBe(true);
    const reply = s.store.thread(asked.thread_id)!.messages.at(-1)!;
    expect(reply.author.kind).toBe("person");
    expect(reply.body).toBe(ODD);
    expect(reply.routed_by).toEqual({ why: "Same bug", placed: true });
  });

  test("not placed: a thread of its own with the person's words, waiting on a session that never takes it", async () => {
    const s = stage();
    const assistant = wired(s);
    assistant.save({ on: true, agent: "claude-code" });
    const { ticket } = assistant.route({ text: ODD });
    await settled();
    const answer = await assistant.decide({ ticket, session: "nobody", why: "guess" });
    const root = s.store.thread(answer.thread_id!)!.messages[0]!;
    expect(root.body).toBe(ODD.trim());
    expect(root.to?.host).toBe(ASSISTANT_WAITING_HOST);
    expect(root.routed_by?.placed).toBe(false);
    expect(existsSync(join(s.dataDir, "inbox", "assistant-pending.json"))).toBe(true);
    expect(assistant.pendingTickets()).toEqual([]);
    // No agent has it: it waits on the person in the list, never in Sent.
    expect(s.store.listRow(answer.thread_id!)?.section).toBe("waiting");
  });

  test("its files are kept from the sweep while it waits; one gone anyway never stops the words: the thread says a file could not be attached", async () => {
    const s = stage();
    const assistant = wired(s);
    assistant.save({ on: true, agent: "claude-code" });
    const log = await upload(s, "old.log", "a log from yesterday");
    const shot = await upload(s, "screen.png", "png bytes");
    const { ticket } = assistant.route({ text: "why does this fail?", uploads: [log, shot] });
    // What the Inbox's upload sweep keeps (inbox.ts keepUploads): the files of a message not written yet.
    expect(assistant.pendingUploads().sort()).toEqual([log, shot].sort());
    await settled();
    // Gone before it could be placed (removed by hand, or a sweep before this start).
    removeInboxUploads(s.store.dir, [log]);
    const answer = await assistant.decide({ ticket, session: "nobody", why: "guess" });
    const root = s.store.thread(answer.thread_id!)!.messages[0]!;
    expect(root.body).toBe("why does this fail?");
    expect(root.attachments?.map((a) => a.name)).toEqual(["screen.png"]);
    expect(root.routed_by?.why).toContain("A file sent with it could not be attached.");
    expect(assistant.pendingTickets()).toEqual([]);
    expect(assistant.pendingUploads()).toEqual([]);
  });

  test("an ended thread a normal reply would still reach (a launched agent a reply starts again) gets the message there", async () => {
    const s = stage();
    const asked = s.store.sendMessage({ project_id: s.project.id, author: { kind: "agent", host: "claude-code", session: "ses-launched" }, body: "Which branch?" }).message;
    // As inbox.ts wires it: a normal reply's own test, with this agent not polling but its launch resuming on a reply.
    const launch = { resumes: (thread: string, session: string) => thread === asked.thread_id && session === "ses-launched", gone: () => false };
    const assistant = wired(s, { reaches: (thread, session) => thereInThread({ askerLive: () => false }, launch, thread).askerLive(session) });
    assistant.save({ on: true, agent: "claude-code" });
    const { ticket } = assistant.route({ text: ODD });
    await settled();
    expect((await assistant.decide({ ticket, thread: asked.thread_id, why: "Same bug" })).placed).toBe(true);
    expect(s.store.thread(asked.thread_id)!.messages.at(-1)!.body).toBe(ODD);
  });

  test("a message it could not place waits in the project the window showed at Send, not the newest thread's", async () => {
    const s = stage();
    const other = s.store.ensureProject({ name: "ledger", root: "/w/ledger" });
    // The newest thread is in harbor; the person pressed Send while looking at ledger.
    s.store.sendMessage({ project_id: s.project.id, author: { kind: "agent", host: "claude-code", session: "ses-1" }, body: "Busy here" });
    const assistant = wired(s);
    assistant.save({ on: true, agent: "claude-code" });
    const { ticket } = assistant.route({ text: ODD, project_id: other.id });
    await settled();
    const answer = await assistant.decide({ ticket, session: "nobody", why: "guess" });
    expect(s.store.thread(answer.thread_id!)!.messages[0]!.project_id).toBe(other.id);
  });
});

describe("Inbox assistant, its one-time initiation", () => {
  /** A fresh install turned on: the initiation's run starts, and its `--done` comes. */
  const initiate = async (w: ReturnType<typeof world>) => {
    await settled();
    const look = w.calls.started.find((p) => p.includes("--done"))!;
    await w.assistant.decide({ ticket: ticketOf(look), done: true });
    return w.calls.started.length;
  };

  test("once it finished, turning it off and on again starts no run", async () => {
    const w = world({}, { initiated: false });
    const runs = await initiate(w);
    expect(runs).toBe(1);
    w.assistant.save({ on: false });
    w.assistant.save({ on: true });
    await settled();
    expect(w.calls.started).toHaveLength(runs);
  });

  test("once it finished, another agent, model or effort starts no run", async () => {
    const w = world({}, { initiated: false });
    const runs = await initiate(w);
    w.assistant.save({ agent: "codex" });
    w.assistant.save({ model: "gpt-5", effort: "high" });
    await settled();
    expect(w.calls.started).toHaveLength(runs);
  });

  test("a message sent before the initiation finished waits for it, then is routed", async () => {
    const w = world({}, { initiated: false });
    const { ticket } = w.assistant.route({ text: ODD });
    await settled();
    // Only the initiation is running; the message has not been handed to a routing run yet.
    expect(w.calls.started).toHaveLength(1);
    expect(w.calls.started[0]).toContain("--done");
    expect(w.calls.waiting).toHaveLength(0);
    await w.assistant.decide({ ticket: ticketOf(w.calls.started[0]!), done: true });
    await settled();
    expect(w.calls.started).toHaveLength(2);
    expect(w.calls.started[1]).toContain(ODD);
    expect((await w.assistant.decide({ ticket, session: "ses-harbor", why: "It owns the harbor tests" })).placed).toBe(true);
    expect(w.calls.newThread[0]!.text).toBe(ODD);
  });

  test("a failed initiation is tried again, and a message sent meanwhile goes to the person, never lost", async () => {
    const asked: string[] = [];
    const w = world({ start: async ({ promptText }) => (asked.push(promptText), { ok: false, code: "untrusted", error: "/w/scratch isn't a trusted folder yet." }) }, { initiated: false });
    const starts = () => asked.length;
    await settled();
    expect(starts()).toBe(1);
    expect(w.assistant.state()).toMatchObject({ looking: false, look_error: "/w/scratch isn't a trusted folder yet." });
    // The next message tries the initiation again; it fails again, so the message waits for the person in its own thread.
    w.assistant.route({ text: ODD });
    await settled();
    expect(starts()).toBe(2);
    // What it tried again is the initiation, not a routing run without notes.
    expect(asked[1]).toContain("--done");
    expect(w.calls.waiting.map((m) => m.text)).toEqual([ODD]);
    expect(w.calls.waiting[0]!.routed.why).toContain("isn't a trusted folder yet");
    expect(w.assistant.pendingTickets()).toEqual([]);
    // And the next save tries once more.
    w.assistant.save({ on: true });
    await settled();
    expect(starts()).toBe(3);
    expect(asked[2]).toContain("--done");
  });

  test("an initiation that runs out of time sends a message waiting on it to the person, and is not counted as done", async () => {
    const w = world({ lookTimeoutMs: 15 }, { initiated: false });
    w.assistant.route({ text: ODD });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(w.calls.waiting.map((m) => m.text)).toEqual([ODD]);
    expect(w.assistant.state()).toMatchObject({ looked_at: null, looking: false });
    w.assistant.save({ on: true });
    await settled();
    expect(w.calls.started.filter((p) => p.includes("--done"))).toHaveLength(2);
  });
});

describe("Inbox assistant, small promises", () => {
  test("a Send whose message could not be kept on disk fails, and the same key again is not a false success", () => {
    const { assistant, dataDir } = world();
    // The pending file's write fails (as a full disk would): its temp file's name is taken by a folder.
    mkdirSync(join(dataDir, "inbox", `assistant-pending.json.${process.pid}.tmp`));
    expect(() => assistant.route({ text: ODD, send_key: "snd_full" })).toThrow();
    expect(() => assistant.route({ text: ODD, send_key: "snd_full" })).toThrow();
    expect(assistant.pendingTickets()).toEqual([]);
  });

  test("a refused pick is said once, without the place's advice to whoever pressed Send", async () => {
    const said = "That session is not live any more: nothing was sent. Pick a live session, or save it as a draft.";
    const w = world({ newThread: async () => { throw new InboxError("session_not_live", said); } });
    const { ticket } = w.assistant.route({ text: ODD });
    const answer = await w.assistant.decide({ ticket, session: "ses-harbor", why: "x" });
    const why = w.calls.waiting[0]!.routed.why;
    expect(why).toBe("Its pick did not work: That session is not live any more: nothing was sent.");
    expect(why).not.toContain("..");
    expect(answer.text).not.toContain("save it as a draft");
  });

  test("a phone's browser over the tailnet sends to it as the window does", async () => {
    const { assistant } = world();
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const host = "box.tail1234.ts.net";
    const req = new Request(`https://${host}/api/inbox/assistant/send`, { method: "POST", headers: { origin: `https://${host}`, host } });
    const res = await assistantRoute(req, "/api/inbox/assistant/send", { assistant, on: () => true, serverSession: "srv", json, readBody: async () => ({ body: ODD, idempotency_key: "snd_phone", serverSession: "srv" }), fromDeviceDoor: false });
    expect(res!.status).toBe(200);
    expect(((await res!.json()) as { ticket: string }).ticket).toMatch(/^ast_/);
  });
});
