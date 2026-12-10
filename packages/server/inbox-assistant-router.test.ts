/**
 * The Inbox assistant (inbox-assistant-router.ts, inbox-assistant-wire.ts, inbox-assistant-routes.ts): the person's
 * words reach the place the assistant picked exactly as written, whatever the assistant does; a failed, slow or wrong
 * pick never loses the message; and with the switch off nothing of it answers. No agent runs: the start is a stand-in.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { parseAssistantCommand } from "../../apps/hook/server/inbox-assistant-command";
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

function world(over: Partial<InboxAssistantDeps> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-assistant-"));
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
    const { calls, dataDir } = world();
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
    expect(calls.stopped).toContain("lch_2");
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
    return { dataDir, store, project };
  };
  const wired = (s: ReturnType<typeof stage>) =>
    wireInboxAssistant({
      dataDir: s.dataDir,
      on: () => true,
      store: s.store,
      compose: { sessionsModel: () => [], startRouted: async () => ({ thread_id: "unused", replayed: false }) },
      launch: { composeBlock: async () => undefined, startEphemeral: async () => ({ ok: true, launchId: "lch_x", session: "run-x", host: "claude-code", deliveredFirstTurn: true }), stopEphemeral: async () => {} },
      resolveProject: async () => s.project,
      wake: () => {},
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
  });
});
