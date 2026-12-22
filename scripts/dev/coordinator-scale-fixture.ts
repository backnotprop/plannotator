/**
 * Fills a SANDBOXED Plannotator Inbox with one coordinator and N made-up worker threads (default 1000), so the Inbox
 * can be measured at that size (docs/agent-guides/inbox-coordinator.md).
 *
 *   PLANNOTATOR_DATA_DIR=$(mktemp -d) bun scripts/dev/coordinator-scale-fixture.ts [--threads N] [--seed S] [--json]
 *
 * Everything is written through the stores the Inbox uses (`InboxStore`, `createInboxCoordinators`), never by hand.
 * Refuses unless PLANNOTATOR_DATA_DIR is set and is a scratch folder under the system temp dir (never ~/.plannotator).
 * Starts no Inbox server, agent CLI, browser or GitHub CLI and makes no network call.
 *
 * Workers are spread over the states the store can show without a live agent: working (a quiet-free thread whose
 * newest message is an agent's), needs you (an open question), in review (an open, non-draft PR on the thread) and
 * done (the coordinator marked it done). Each has 2 to 5 messages; most have a status line; the chat holds 100 asks.
 */
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { parseInboxThreadPullRefs, type InboxAuthor } from "../../packages/core/inbox-types";
import { createInboxCoordinators } from "../../packages/server/inbox-coordinators";
import { InboxStore } from "../../packages/shared/inbox/store";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

export interface FixtureOptions {
  dataDir: string;
  threads?: number;
  seed?: number;
}

export interface FixtureSummary {
  data_dir: string;
  threads: number;
  seed: number;
  asks: number;
  /** Read back from the stores after writing. */
  states: { working: number; needs_you: number; in_review: number; done: number };
  open_questions: number;
  status_lines: number;
  messages: number;
  seconds: { fill: number; list_cold: number; list_warm: number };
  bytes_on_disk: number;
}

export const FIXTURE_ASKS = 100;

/** Refusal for anything but a scratch data dir under the system temp folder. */
export function requireTempDataDir(dir: string | undefined): string {
  refuseRealDataDir(dir, "coordinator-scale-fixture");
  const real = realpathSync(dir!);
  const temp = realpathSync(tmpdir());
  if (!real.startsWith(`${temp}${sep}`)) throw new Error(`coordinator-scale-fixture: refusing ${dir}: not inside the system temp folder (${temp}).`);
  return dir!;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sizeOf(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const stat = lstatSync(join(dir, name));
    total += stat.isDirectory() ? sizeOf(join(dir, name)) : stat.size;
  }
  return total;
}

const TOPICS = ["retry worker", "invoice export", "login rate limit", "search index", "CSV importer", "webhook signing", "cache warmup", "audit log", "billing proration", "mobile push"];
const STEPS = ["Read the code around it.", "Wrote the change and a test.", "Ran the suite; it passes.", "Pushed the branch.", "Rebased onto main.", "Addressed the first round of notes."];
const question = (n: number) => [":::question", `Worker ${n}: which option should it take?`, "", "- [ ] The small change", "- [ ] The bigger refactor", ":::"].join("\n");

export function fillFixture(options: FixtureOptions): FixtureSummary {
  const dataDir = requireTempDataDir(options.dataDir);
  const n = options.threads ?? 1000;
  const seed = options.seed ?? 1;
  const rand = rng(seed);
  const started = performance.now();

  const store = InboxStore.open(dataDir);
  const coordinators = createInboxCoordinators(dataDir);
  const project = store.ensureProject({ name: "scale-fixture", root: "/work/scale-fixture" });
  const agent = (session: string): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: "claude-code", session, name: null });

  // The coordinator's chat, with enough messages for the asks to point at.
  const chatAuthor = agent("ses_fixture_coordinator");
  let last: string | null = null;
  const chatMessages: string[] = [];
  let chatThread = "";
  for (let i = 0; i < 10; i++) {
    const sent = store.sendMessage({ project_id: project.id, author: chatAuthor, body: `Coordinator note ${i + 1}: the board is up to date.`, ...(last ? { reply_to: last } : { subject: "Coordinator" }) });
    last = sent.message.id;
    chatThread = sent.message.thread_id;
    chatMessages.push(last);
  }
  const coordinator = coordinators.make({ thread_id: chatThread, name: "Scale fixture" });

  // Exact quotas, dealt out in a seeded order.
  const quota = Math.round(n * 0.2);
  const kinds: ("needs_you" | "in_review" | "done" | "working")[] = Array.from({ length: n }, (_, i) => (i < quota ? "needs_you" : i < 2 * quota ? "in_review" : i < 3 * quota ? "done" : "working"));
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j]!, kinds[i]!];
  }

  let statusLines = 0;
  for (let i = 0; i < n; i++) {
    const kind = kinds[i]!;
    const author = agent(`ses_fixture_w${i}`);
    const topic = TOPICS[Math.floor(rand() * TOPICS.length)]!;
    const rounds = 2 + Math.floor(rand() * 4);
    let prev: string | null = null;
    let thread = "";
    let first = "";
    for (let m = 0; m < rounds; m++) {
      const lastRound = m === rounds - 1;
      const body = [`Worker ${i}, step ${m + 1}: ${STEPS[Math.floor(rand() * STEPS.length)]}`, ...(lastRound && kind === "needs_you" ? ["", question(i), ...(rand() < 0.3 ? ["", question(i + n)] : [])] : [])].join("\n");
      const sent = store.sendMessage({ project_id: project.id, author, body, ...(prev ? { reply_to: prev } : { subject: `${topic} #${i}` }) });
      prev = sent.message.id;
      if (!first) first = prev;
      thread = sent.message.thread_id;
    }
    if (kind === "in_review") {
      const parsed = parseInboxThreadPullRefs([`acme/app#${1000 + i}`], "add");
      if ("error" in parsed) throw new Error(parsed.error);
      store.changeThreadPulls({ thread_id: thread, add: parsed.refs, by: { kind: "agent", session: author.session, host: author.host, name: null } });
      store.setThreadPullState(thread, parsed.refs[0]!.key, { state: "open", title: `${topic} #${i}`, base: "main", head: `fixture/w${i}` });
    }
    coordinators.add(coordinator.id, { thread_id: thread, how: "adopted", from_message_id: first });
    if (rand() < 0.7) {
      coordinators.setStatusLine(coordinator.id, thread, `${kind === "needs_you" ? "Waiting on your answer" : kind === "in_review" ? "PR open, waiting on review" : kind === "done" ? "Finished" : "Working on"}: ${topic}`);
      statusLines++;
    }
    if (kind === "done") coordinators.done(coordinator.id, thread);
  }

  const askStates = ["open", "in-progress", "complete"] as const;
  for (let a = 0; a < FIXTURE_ASKS; a++) {
    coordinators.setAsk(coordinator.id, { key: `ask-${a + 1}`, message_id: chatMessages[a % chatMessages.length]!, name: `Ask ${a + 1}`, state: askStates[a % 3]! });
  }
  const fill = (performance.now() - started) / 1000;

  // Read back through fresh stores, as a restarted Inbox would.
  const t0 = performance.now();
  const reread = createInboxCoordinators(dataDir);
  const cold = reread.list();
  const list_cold = (performance.now() - t0) / 1000;
  const t1 = performance.now();
  reread.list();
  const list_warm = (performance.now() - t1) / 1000;

  const back = InboxStore.open(dataDir);
  const held = cold.find((c) => c.id === coordinator.id)!;
  const states = { working: 0, needs_you: 0, in_review: 0, done: 0 };
  let openQuestions = 0;
  let messages = 0;
  for (const m of held.managed) {
    const thread = back.threadMessages(m.thread_id);
    messages += thread.length;
    const open = thread.reduce((sum, msg) => sum + (back.questionsOf(msg.id) ?? []).filter((q) => !q.answer).length, 0);
    openQuestions += open;
    if (m.done_at) states.done++;
    else if (open > 0) states.needs_you++;
    else if (back.threadPulls(m.thread_id).some((p) => p.state === "open")) states.in_review++;
    else states.working++;
  }
  return { data_dir: dataDir, threads: held.managed.length, seed, asks: held.asks?.length ?? 0, states, open_questions: openQuestions, status_lines: statusLines, messages, seconds: { fill, list_cold, list_warm }, bytes_on_disk: sizeOf(dataDir) };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (import.meta.main) {
  try {
    const threads = arg("--threads") === undefined ? 1000 : Number(arg("--threads"));
    const seed = arg("--seed") === undefined ? 1 : Number(arg("--seed"));
    if (!Number.isInteger(threads) || threads < 1) throw new Error("--threads: a whole number, 1 or more.");
    if (!Number.isInteger(seed)) throw new Error("--seed: a whole number.");
    const summary = fillFixture({ dataDir: process.env.PLANNOTATOR_DATA_DIR ?? "", threads, seed });
    if (process.argv.includes("--json")) console.log(JSON.stringify(summary, null, 2));
    else {
      const s = summary;
      console.log(`${s.threads} workers, ${s.asks} asks, ${s.messages} messages in ${s.data_dir}`);
      console.log(`states: ${Object.entries(s.states).map(([k, v]) => `${k} ${v}`).join(", ")}; ${s.open_questions} open questions, ${s.status_lines} status lines`);
      console.log(`fill ${s.seconds.fill.toFixed(2)} s; coordinator list read ${s.seconds.list_cold.toFixed(4)} s cold, ${s.seconds.list_warm.toFixed(4)} s warm; ${s.bytes_on_disk} bytes on disk`);
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
