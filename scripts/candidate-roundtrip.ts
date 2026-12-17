/**
 * The way there and back for a candidate, on one store:
 *
 *   bun scripts/candidate-roundtrip.ts <candidate binary> <release binary>
 *
 * In a scratch data folder (never ~/.plannotator): the latest release's Inbox writes the store (threads in three
 * projects, replies, questions, an answer, a draft, a snooze, Priority, a pin, a rule), the candidate opens it and
 * must show the same records, uses it (an answer, a reply, a new thread with a question, a draft, a snooze, a pin, a
 * rule), and the release opens it again and must show exactly what the candidate left. Records are compared, not
 * counts: every thread's row, every message and its question answers, archived threads, drafts, the Inbox's side
 * files (snoozes, Priority, pins, rules) and config.json; state.json must keep every key. Not seen here: linked
 * computers, routines, tags, and the notes and MCP entries an Inbox writes into agents' configs (off in this run).
 * Run by .github/workflows/candidate.yml before a candidate is published; no browser, no network but 127.0.0.1.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NO_BROWSER } from "../tests/helpers/no-browser";

const [candidate, release] = process.argv.slice(2).map((p) => resolve(p));
if (!candidate || !release) {
  console.error("usage: bun scripts/candidate-roundtrip.ts <candidate binary> <release binary>");
  process.exit(2);
}
const root = realpathSync(mkdtempSync(join(tmpdir(), "candidate-roundtrip-")));
const home = join(root, "home");
const dataDir = join(root, "data");
for (const d of [home, join(dataDir, "inbox")]) mkdirSync(d, { recursive: true });
const env: Record<string, string> = {
  PATH: "/usr/bin:/bin",
  HOME: home,
  PLANNOTATOR_DATA_DIR: dataDir,
  PLANNOTATOR_TEST_SANDBOX: root,
  PLANNOTATOR_BROWSER: NO_BROWSER,
  NO_BROWSER,
  PLANNOTATOR_INBOX_CONNECT: "0",
  PLANNOTATOR_INBOX_TAILSCALE: "0",
  PLANNOTATOR_INBOX_PHONES: "0",
  PLANNOTATOR_INBOX_NOTES: "0",
  PLANNOTATOR_UPDATE_CHECK: "0",
  PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
  PLANNOTATOR_LAUNCH_URL: "off",
  NO_ANON_PING: "1",
};

function run(bin: string, args: string[]) {
  const r = spawnSync(bin, args, { env, cwd: root, encoding: "utf8", timeout: 90_000 });
  if (r.status !== 0) throw new Error(`${bin} ${args.join(" ")}: exit ${r.status}\n${r.stderr}`);
  return r.stdout.trim();
}
function start(bin: string): string {
  run(bin, ["inbox", "--background"]);
  const { port } = JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")) as { port: number };
  return `http://127.0.0.1:${port}`;
}
async function mcp(base: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { agent_host: "claude-code", ...args } } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const body = JSON.parse(line ? line.slice(5) : text) as { result?: { structuredContent?: unknown; isError?: boolean } };
  if (!body.result || body.result.isError) throw new Error(`${name} failed: ${text.slice(0, 300)}`);
  return body.result.structuredContent as { thread_id: string; message_id: string };
}
async function press(base: string, path: string, body: object) {
  const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
  const r = await fetch(base + path, { method: "POST", headers: { Origin: base, "Content-Type": "application/json" }, body: JSON.stringify({ serverSession, ...body }) });
  if (!r.ok) throw new Error(`${path} refused (${r.status}): ${(await r.text()).slice(0, 200)}`);
}
const get = async (base: string, path: string) => (await fetch(base + path)).json() as Promise<any>;
/** The same record whichever run reads it: the reader's own session token left out. */
const plain = (v: unknown): string => JSON.stringify(v, (k, x) => (k === "serverSession" || k === "server_session" ? undefined : x));
const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);
const file = (rel: string) => {
  try {
    return readFileSync(join(dataDir, rel), "utf8");
  } catch {
    return null;
  }
};

async function snapshot(base: string) {
  const list = await get(base, "/api/inbox/threads");
  const records: Record<string, string> = {};
  const ids: string[] = [];
  let answered = 0;
  for (const s of list.sections ?? []) {
    for (const r of s.threads ?? []) {
      const id = r.thread_id ?? r.id;
      ids.push(id);
      records[`row ${id}`] = `${s.id}|unread=${!!r.unread}|priority=${!!(r.priority ?? r.prioritized)}|pinned=${!!r.pinned}`;
    }
  }
  const archived = (await get(base, "/api/inbox/threads/archived").catch(() => null)) as unknown;
  const archivedIds = [...new Set(plain(archived).match(/thr_[A-Za-z0-9_-]+/g) ?? [])];
  for (const id of [...new Set([...ids, ...archivedIds])].sort()) {
    const t = (await get(base, `/api/inbox/threads/${id}`)).thread;
    if (!t) {
      records[`thread ${id}`] = "MISSING";
      continue;
    }
    records[`thread ${id}`] = `name=${t.thread_name ?? t.name ?? ""}|archived=${!!(t.resolved ?? t.archived)}`;
    for (const m of t.messages ?? []) {
      answered += (m.questions ?? []).filter((q: any) => q.answer).length;
      records[`message ${m.id}`] = `${id}|${hash(m.body ?? "")}|${plain((m.questions ?? []).map((q: any) => [q.key, q.state, q.answer?.selected ?? null, q.answer?.words ?? null]))}`;
    }
  }
  records.drafts = plain(await get(base, "/api/inbox/drafts"));
  for (const f of ["inbox/snoozes.json", "inbox/priority.json", "inbox/pins.json", "inbox/rules.json", "config.json"]) records[`file ${f}`] = String(file(f));
  const stateKeys = Object.keys(JSON.parse(file("state.json") ?? "{}")).sort();
  return { records, stateKeys, threads: ids.length, messages: Object.keys(records).filter((k) => k.startsWith("message ")).length, answered };
}
type Snap = Awaited<ReturnType<typeof snapshot>>;
function diff(a: Snap, b: Snap): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a.records), ...Object.keys(b.records)])) {
    if (a.records[k] !== b.records[k]) out.push(`${k}: ${String(a.records[k]).slice(0, 160)} -> ${String(b.records[k]).slice(0, 160)}`);
  }
  for (const k of a.stateKeys) if (!b.stateKeys.includes(k)) out.push(`state.json lost ${k}`);
  return out;
}

const question = (prompt: string, ...labels: string[]) => [":::question", prompt, "", ...labels.map((l) => `- [ ] ${l}`), ":::"].join("\n");
async function answer(base: string, threadId: string, label: string, key: string) {
  const t = (await get(base, `/api/inbox/threads/${threadId}`)).thread as { messages: { id: string; questions?: { key: string; revision?: number; kind?: string; prompt?: string; answer?: unknown }[] }[] };
  const m = t.messages.find((x) => x.questions?.some((q) => !q.answer))!;
  const q = m.questions!.find((x) => !x.answer)!;
  await press(base, `/api/inbox/messages/${m.id}/reply`, { words: `${label}.`, idempotency_key: key, questions: [{ key: q.key, revision: q.revision ?? 1, answer: { v: 1, key: q.key, kind: q.kind ?? "single", prompt: q.prompt ?? "", selected: [label] } }] });
}

const steps: { step: string; threads: number; messages: number; answered: number; differences: string[] }[] = [];
const note = (step: string, s: Snap, differences: string[] = []) => steps.push({ step, threads: s.threads, messages: s.messages, answered: s.answered, differences: differences.slice(0, 20) });
let failure = "";
try {
  // 1. The release writes the store.
  let base = start(release);
  const asked: string[] = [];
  const threads: string[] = [];
  for (const [p, project] of ["harbor", "fern-api", "quill-docs"].entries()) {
    const folder = join(home, "src", project);
    mkdirSync(folder, { recursive: true });
    for (let i = 0; i < 4; i++) {
      const session = { project_path: folder, agent_session: `ses-${p}-${i}` };
      const first = await mcp(base, "send_message", { ...session, subject: `${project} change ${i}`, body: `Starting on ${project} change ${i}.` });
      await mcp(base, "send_message", { ...session, reply_to: first.message_id, body: i % 2 ? question("Ship it today?", "Yes", "Wait") : "Pushed; Ada Novak has the notes." });
      threads.push(first.thread_id);
      if (i % 2) asked.push(first.thread_id);
    }
  }
  const harbor = join(home, "src", "harbor");
  await mcp(base, "plannotator_inbox", { action: "add_rule", rule: "Decide tests yourself.", project_path: harbor, agent_session: "ses-0-0" });
  await answer(base, asked[0]!, "Yes", "release-1");
  await press(base, `/api/inbox/threads/${threads[2]}/draft`, { body: "Ask Bob Tully about the totals." });
  await press(base, `/api/inbox/threads/${threads[3]}/snooze`, { until: "2027-01-05T09:00:00.000Z" });
  await press(base, `/api/inbox/threads/${threads[4]}/priority`, { on: true, priority: true });
  await press(base, `/api/inbox/threads/${threads[5]}/pin`, { pinned: true });
  await Bun.sleep(1000);
  const seeded = await snapshot(base);
  note("release wrote", seeded);
  run(release, ["inbox", "stop"]);

  // 2. The candidate opens it, then uses it.
  base = start(candidate);
  const opened = await snapshot(base);
  note("candidate opened", opened, diff(seeded, opened));
  await answer(base, asked[1]!, "Wait", "candidate-1");
  await press(base, `/api/inbox/threads/${threads[6]}/draft`, { body: "Charlie Dunn checks the docs first." });
  await press(base, `/api/inbox/threads/${threads[7]}/snooze`, { until: "2027-01-06T09:00:00.000Z" });
  await press(base, `/api/inbox/threads/${threads[8]}/pin`, { pinned: true });
  await mcp(base, "send_message", { project_path: harbor, agent_session: "ses-new", subject: "Written on the candidate", body: `New thread.\n\n${question("Raise the limit?", "Yes", "No")}` });
  await mcp(base, "plannotator_inbox", { action: "add_rule", rule: "Keep commits small.", project_path: harbor, agent_session: "ses-new" });
  await Bun.sleep(1000);
  const used = await snapshot(base);
  note("candidate used", used);
  run(candidate, ["inbox", "stop"]);

  // 3. The release opens what the candidate left.
  base = start(release);
  const back = await snapshot(base);
  note("release opened", back, diff(used, back));
  run(release, ["inbox", "stop"]);
  if (used.threads <= seeded.threads || used.answered <= seeded.answered || seeded.answered === 0) failure = "the candidate's own writes did not show";
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
}
console.log(JSON.stringify({ candidate: run(candidate, ["--version"]), release: run(release, ["--version"]), steps, failure: failure || null }, null, 2));
const differing = steps.filter((s) => s.differences.length);
try {
  rmSync(root, { recursive: true, force: true });
} catch {
  // A scratch folder; the runner goes away.
}
if (failure || differing.length) {
  console.error(failure ? `The round trip failed: ${failure}` : `Records changed across a switch: ${differing.map((s) => s.step).join(", ")}`);
  process.exit(1);
}
console.log("The candidate opens the release's store and the release opens the candidate's, record for record.");
