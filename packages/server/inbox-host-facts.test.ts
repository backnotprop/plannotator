/**
 * What Codex says of its own sessions (inbox-host-facts.ts). What regresses:
 *  - a hand-started Codex shows no model, effort or context, or the numbers of an earlier turn;
 *  - an ended or stopped agent still shows them;
 *  - a record that does not say how full the window is reads as 0%.
 */
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxAgentsGroup, type InboxAgentsEvidence } from "./inbox-agents-list";
import { codexRolloutDayFolders } from "./inbox-codex-wake";
import { codexCallFacts, createCodexContextReader, createHostFacts } from "./inbox-host-facts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-host-facts-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

const THREAD = "019b0a00-0000-7000-8000-000000000001";
const line = (type: string, payload: object) => `${JSON.stringify({ timestamp: "2026-12-19T10:00:00.000Z", type, payload })}\n`;
const count = (tokens: number | null) =>
  line("event_msg", { type: "token_count", info: tokens === null ? null : { total_token_usage: { total_tokens: 900_000 }, last_token_usage: { total_tokens: tokens }, model_context_window: 200_000 }, rate_limits: null });

const listed = (facts: ReturnType<typeof createHostFacts>, live: boolean) =>
  inboxAgentsGroup({
    sessions: [{ session: THREAD, host: "codex", root: null, startedAt: 1, lastSeen: Date.now(), live, busy: false, label: null }],
    launches: [], waits: [], archived: new Set(), projectOf: () => null, projectById: () => null, lastHeardOf: () => null,
    continuedBy: () => null, continuesOf: () => [], labels: true, hostFactsOf: facts.of,
  } as InboxAgentsEvidence).agents[0]!;

test("a hand-started Codex shows what its tool call and its own record say, only while it is live", async () => {
  const facts = createHostFacts();
  const read = createCodexContextReader({ home: () => home, note: (thread, said) => facts.note(thread, "codex", said), settleMs: 100 });
  const dir = join(home, "sessions", codexRolloutDayFolders(THREAD)[0]!);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-12-19T10-00-00-${THREAD}.jsonl`);
  writeFileSync(file, line("session_meta", { id: THREAD }) + count(null));

  facts.note(THREAD, "codex", codexCallFacts({ "x-codex-turn-metadata": { model: "gpt-6.3-astra", reasoning_effort: "xhigh" } })!);
  await read(THREAD);
  expect(listed(facts, true)).toMatchObject({ model: "gpt-6.3-astra", effort: "xhigh" });
  expect(listed(facts, true).context).toBeUndefined();

  // The count comes just after the call that set off the read.
  const reading = read(THREAD);
  appendFileSync(file, count(50_000) + line("response_item", { type: "message", text: "x".repeat(300_000) }) + count(130_000) + count(null));
  await reading;
  expect(listed(facts, true).context).toBe(65);
  const ended = listed(facts, false);
  expect([ended.model, ended.effort, ended.context]).toEqual([undefined, undefined, undefined]);
});

test("the windows read the agents again when a fact changes, not for each small step of the context", () => {
  const facts = createHostFacts();
  facts.note(THREAD, "codex", { model: "gpt-6.3-astra", effort: "high", context: 50 });
  const before = facts.version();
  facts.note(THREAD, "codex", { context: 52 });
  expect(facts.version()).toBe(before);
  facts.note(THREAD, "codex", { context: 55 });
  facts.note(THREAD, "codex", { effort: "none" });
  expect(facts.version()).toBe(before + 2);
  expect(facts.of(THREAD)).toEqual({ model: "gpt-6.3-astra", effort: null, context: 55 });
});
