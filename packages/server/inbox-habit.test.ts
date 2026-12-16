/**
 * The person keeps taking the recommendation on one kind of question (shared/inbox/habit.ts), on a real Inbox: the
 * reply that does it again carries the note to the session that asked, in the paragraph every connection prints. What
 * regresses: the note missing from the wake, on the first answers of a kind, or on a reply with no answers.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_BRIDGE_POLL_PATH, inboxWakeText, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

test("the reply that takes the same kind of recommendation a third time tells the asking session, by that reply's id", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-habit-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const project = server.store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const wakeOf = async (session: string, messageId: string, reply: Record<string, unknown>) => {
    // The session polls once first, as a connected agent does: the reply then waits for it.
    const poll = async () => parseInboxBridgeCommands(await (await post(INBOX_BRIDGE_POLL_PATH, { session, host: "codex", project_path: project.root, waitMs: 0 }, { Authorization: `Bearer ${server.token}` })).text());
    await poll();
    expect((await post(`/api/inbox/messages/${messageId}/reply`, { serverSession: server.serverSession, idempotency_key: `r-${messageId}`, ...reply })).status).toBe(200);
    const command = (await poll()).at(-1)!;
    return { id: command.id, text: inboxWakeText(command) };
  };
  const ask = (session: string, prompt: string) =>
    server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session, name: null }, body: `:::question\n${prompt}\n\n- [ ] Yes\n- [ ] Wait\n\nRecommended: Yes\n:::`, idempotency_key: `k-${session}` }).message.id;
  const answer = (messageId: string, pick: string) => {
    const q = server.store.questionsOf(messageId)[0]!;
    return { questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [pick] } }] };
  };
  const answered = async (session: string, prompt: string, pick = "Yes") => {
    const id = ask(session, prompt);
    return wakeOf(session, id, answer(id, pick));
  };
  for (const [n, other] of ["Which colour should the sidebar be?", "Where does a pinned card open?", "How long are old drafts kept?"].entries()) await answered(`ses_other_${n}`, other, "Wait");

  expect((await answered("ses_1", "Good to merge the picker once its review is clean?")).text).not.toContain("add_rule");
  expect((await answered("ses_2", "Good to merge the footer once its review is clean?")).text).not.toContain("add_rule");
  const third = await answered("ses_3", "Good to merge the search once its review is clean?");
  expect(third.text).toContain(`add_rule, reply_to: "${third.id}"`);
  expect(third.text).toContain("Good to merge the picker once its review is clean?");
  // Words alone, with the question left open: nothing was answered.
  const words = await wakeOf("ses_4", ask("ses_4", "Good to merge the header once its review is clean?"), { words: "I'll look tonight." });
  expect(words.text).toContain("I'll look tonight.");
  expect(words.text).not.toContain("add_rule");
});
