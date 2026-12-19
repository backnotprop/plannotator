/**
 * The ghost thread of any thread with two or more agents on the Inbox's side (inbox-ghost-route.ts, inbox-swarm-wake.ts).
 * The failures these guard: `plannotator inbox ghost`'s route refusing an agent of the thread or taking an outsider, a
 * device door reaching the agents' route, the window's pane read or Send going missing, a swarm's thread answered by
 * this route instead of Swarm's, a ghost message handed as the person's reply (no notice, or a notice that names
 * `swarm say` where there is no swarm), and the hint on the person's wake missing or handed twice.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_UNKNOWN_AUTHOR_FOR_AGENT, type InboxAuthor, type InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { GHOST_WORDS } from "@plannotator/shared/inbox/ghost-thread";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { SWARM_WORDS, joinSwarm, saySwarm, startSwarm } from "@plannotator/shared/inbox/swarm";
import { ghostRoute } from "./inbox-ghost-route";
import { ghostWakeOf, swarmNoticeOf } from "./inbox-swarm-wake";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const CLAUDE: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_claude", name: "Claude Code" };
const CODEX: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: "ses_codex", name: "Codex" };

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-ghost-route-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date() });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const thread = store.sendMessage({ project_id: project.id, author: CLAUDE, body: "Ledger export: the plan.", subject: "Ledger export" }).message.id;
  const codexMessage = store.sendMessage({ project_id: project.id, author: CODEX, body: "I take the CSV writer.", reply_to: thread }).message.id;
  const readBody = async (req: Request) => (await req.json()) as Record<string, unknown>;
  const call = async (path: string, init?: { method?: string; body?: unknown }, door = false) => {
    const url = new URL(`http://127.0.0.1:1${path}`);
    const req = new Request(url, { method: init?.method ?? "GET", ...(init?.body ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } } : {}) });
    const res = await ghostRoute(req, url, { store }, readBody, door);
    return { status: res!.status, json: (await res!.json()) as Record<string, unknown> };
  };
  return { store, project, thread, codexMessage, call };
}

const command = (id: string, threadId: string, body: string): InboxReplyCommand => ({ type: "reply", id, thread_id: threadId, reply_to: threadId, subject: null, body, url: "http://127.0.0.1:1" });

test("an agent of the thread writes through the agents' route; an outsider and a device door do not", async () => {
  const { store, thread, call } = world();
  const said = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Which date format?", to: "Codex", by: { session: CLAUDE.session, host: "claude-code" } } });
  expect(said.status).toBe(200);
  expect(said.json.text).toBe(GHOST_WORDS.said("Codex"));
  const message = store.message(said.json.message_id as string)!;
  expect(store.ghostParentOf(message.thread_id)).toBe(thread);
  expect(store.ghostWaitsFor(message)).toEqual([CODEX.session]);
  const outsider = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Hi", by: { session: "ses_outsider" } } });
  expect(outsider).toEqual({ status: 409, json: { code: "not_in_thread", error: GHOST_WORDS.notInThread(thread) } });
  const door = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Hi", by: { session: CLAUDE.session } } }, true);
  expect(door.status).toBe(404);
});

test("the window's pane reads it, the person's Send writes to the agents, and opening clears the count", async () => {
  const { thread, call } = world();
  await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "ISO 8601, then.", by: { session: CODEX.session } } });
  const read = await call(`/api/inbox/threads/${thread}/ghost`);
  expect(read.status).toBe(200);
  expect((read.json.ghost as { ghost_unread: number }).ghost_unread).toBe(1);
  expect((read.json.messages as { body: string }[]).map((m) => m.body)).toEqual(["ISO 8601, then."]);
  const seen = await call(`/api/inbox/threads/${thread}/ghost`, { method: "POST", body: { seen: true } });
  expect((seen.json.ghost as { ghost_unread: number }).ghost_unread).toBe(0);
  const sent = await call(`/api/inbox/threads/${thread}/ghost`, { method: "POST", body: { say: { text: "Agreed.", to: "Claude Code" } } });
  const last = (sent.json.messages as { author: { kind: string }; tags: { session: string }[] }[]).at(-1)!;
  expect(last.author.kind).toBe("person");
  expect(last.tags.map((t) => t.session)).toEqual([CLAUDE.session]);
});

test("a swarm's thread is Swarm's: the pane route refuses it and the agents' route says it as swarm say does", async () => {
  const { store, thread, call } = world();
  startSwarm(store, thread);
  joinSwarm(store, thread, { session: CLAUDE.session, host: "claude-code", name: null });
  joinSwarm(store, thread, { session: CODEX.session, host: "codex", name: null });
  expect((await call(`/api/inbox/threads/${thread}/ghost`)).json.code).toBe("is_swarm");
  const said = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Plan?", by: { session: CLAUDE.session, host: "claude-code" } } });
  expect(said.json.text).toBe(SWARM_WORDS.said("everyone"));
  // A swarm's ghost words keep Swarm's notice.
  const words = saySwarm(store, thread, { session: CODEX.session, host: "codex", name: null }, "Fine.").message;
  expect(swarmNoticeOf(store, words)).toBe(SWARM_WORDS.wake("Codex"));
});

test("a ghost message is a notice naming the ghost command and the thread, with Swarm off too", async () => {
  const { store, thread, call } = world();
  const said = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Done.", by: { session: CODEX.session } } });
  const message = store.message(said.json.message_id as string)!;
  const wake = ghostWakeOf(store, message, command(message.id, message.thread_id, message.body), false, CLAUDE.session);
  expect(wake.moved).toBe(true);
  expect(wake.notice).toBe(GHOST_WORDS.wake("Codex", thread));
  expect(wake.body).toBe("Done.");
  expect(wake.notice!.length).toBeLessThanOrEqual(300);
});

test("a shell that names no session: its host's one agent writes; two of that host or none are told to pass --session, no ids listed", async () => {
  const { store, project, thread, call } = world();
  for (const session of ["ses_oc_a", "ses_oc_b"]) store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "opencode", session, name: "OpenCode" }, body: "Here.", reply_to: thread });
  const bodies = [{ host: "opencode", name: "OpenCode" }, { name: "Gemini CLI" }, {}].map((by) => ({ thread, text: "Hi.", by }));
  const [two, noHost, none] = await Promise.all(bodies.map((body) => call("/api/inbox/ghost", { method: "POST", body })));
  expect(two).toEqual({ status: 422, json: { code: "session_unknown", error: GHOST_WORDS.nameYourself("OpenCode") } });
  expect(noHost.json.error).toBe(GHOST_WORDS.nameYourself("Gemini CLI"));
  expect(none.json.error).toBe(GHOST_WORDS.nameYourself(null));
  for (const answer of [two, noHost, none]) expect(String(answer.json.error)).not.toMatch(/ses_/);
  expect(store.ghostIdOf(thread)).toBeNull();
  const said = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Ready?", to: "Codex", by: { host: "claude-code", name: "Claude Code" } } });
  expect(said.status).toBe(200);
  const message = store.message(said.json.message_id as string)!;
  expect(message.author).toMatchObject({ kind: "agent", session: CLAUDE.session });
  expect(store.ghostWaitsFor(message)).toEqual([CODEX.session]);
});

test("the person's first message to each agent of a two-agent thread carries the hint once", () => {
  const { store, thread, codexMessage } = world();
  const toCodex = store.sendReply(codexMessage, { words: "Use semicolons.", idempotency_key: "r1" }).reply;
  const hinted = ghostWakeOf(store, toCodex, command(toCodex.id, thread, "Use semicolons."), false, CODEX.session);
  expect(hinted.body).toBe(`Use semicolons.\n\n${GHOST_WORDS.hint(thread)}`);
  const again = store.sendReply(codexMessage, { words: "And quote fields.", idempotency_key: "r2" }).reply;
  expect(ghostWakeOf(store, again, command(again.id, thread, "And quote fields."), false, CODEX.session).body).toBe("And quote fields.");
});

test("an author of a kind this build does not know gets a notice with no --to; an agent's notice is unchanged", async () => {
  const { store, thread, call } = world();
  const said = await call("/api/inbox/ghost", { method: "POST", body: { thread, text: "Done.", by: { session: CODEX.session } } });
  const message = store.message(said.json.message_id as string)!;
  const unknown = { ...message, author: { kind: "kind-from-a-newer-build", name: "the person" } } as unknown as InboxMessage;
  expect(swarmNoticeOf(store, message)).toBe(`Codex wrote to you in the side thread of thread ${thread}. Answer only if it asks something or you have something it needs: plannotator inbox ghost --thread ${thread} --to "Codex" "<text>". Never reply only to acknowledge.`);
  expect(swarmNoticeOf(store, unknown)).toBe(`${INBOX_UNKNOWN_AUTHOR_FOR_AGENT} wrote to you in the side thread of thread ${thread}. Answer only if it asks something or you have something it needs: plannotator inbox ghost --thread ${thread} "<text>". Never reply only to acknowledge.`);
  const swarm = world();
  startSwarm(swarm.store, swarm.thread);
  joinSwarm(swarm.store, swarm.thread, { session: CLAUDE.session, host: "claude-code", name: null });
  joinSwarm(swarm.store, swarm.thread, { session: CODEX.session, host: "codex", name: null });
  const words = saySwarm(swarm.store, swarm.thread, { session: CODEX.session, host: "codex", name: null }, "Fine.").message;
  expect(swarmNoticeOf(swarm.store, words)).toBe(`Codex wrote in the swarm's ghost thread. Answer only if it asks something or you have something they need: plannotator inbox swarm say "<text>" --to Codex. Never reply only to acknowledge.`);
  expect(swarmNoticeOf(swarm.store, { ...words, author: unknown.author })).toBe(`${INBOX_UNKNOWN_AUTHOR_FOR_AGENT} wrote in the swarm's ghost thread. Answer only if it asks something or you have something they need: plannotator inbox swarm say "<text>". Never reply only to acknowledge.`);
});
