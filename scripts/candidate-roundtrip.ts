/**
 * The way back from a candidate: can the latest release open a store a candidate wrote?
 *
 *   bun scripts/candidate-roundtrip.ts <candidate binary> <release binary>
 *
 * In a scratch data folder (never ~/.plannotator) the candidate's Inbox starts, agents write threads in three
 * projects with replies and questions, the person answers one; then the release's Inbox starts on the same store.
 * Exits 1 when the release does not start or shows fewer threads, messages or answers than the candidate did.
 * Run by .github/workflows/candidate.yml before a candidate is published; it opens no browser and no network but
 * 127.0.0.1.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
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
async function send(base: string, folder: string, session: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { project_path: folder, agent_session: session, agent_host: "claude-code", ...args } } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const sent = JSON.parse(line ? line.slice(5) : text).result?.structuredContent as { thread_id: string; message_id: string } | undefined;
  if (!sent) throw new Error(`send_message failed: ${text.slice(0, 300)}`);
  return sent;
}
async function count(base: string) {
  const list = (await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections?: { threads?: { thread_id?: string; id?: string }[] }[] };
  const ids = (list.sections ?? []).flatMap((s) => (s.threads ?? []).map((t) => t.thread_id ?? t.id ?? ""));
  let messages = 0;
  let answered = 0;
  for (const id of ids) {
    const t = (await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as { thread?: { messages: { questions?: { answer?: unknown }[] }[] } };
    messages += t.thread?.messages.length ?? 0;
    answered += (t.thread?.messages ?? []).flatMap((m) => m.questions ?? []).filter((q) => q.answer).length;
  }
  return { threads: ids.length, messages, answered };
}

const question = (prompt: string, ...labels: string[]) => [":::question", prompt, "", ...labels.map((l) => `- [ ] ${l}`), ":::"].join("\n");
let base = start(candidate);
const asked: { message_id: string }[] = [];
for (const [p, project] of ["harbor", "fern-api", "quill-docs"].entries()) {
  const folder = join(home, "src", project);
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < 4; i++) {
    const first = await send(base, folder, `ses-${p}-${i}`, { subject: `${project} change ${i}`, body: `Starting on ${project} change ${i}.` });
    await send(base, folder, `ses-${p}-${i}`, { reply_to: first.message_id, body: i % 2 ? question("Ship it today?", "Yes", "Wait") : "Pushed; Ada Novak has the notes." });
    if (i % 2) asked.push(first);
  }
}
const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
const target = asked[0]!;
const thread = (await (await fetch(`${base}/api/inbox/messages/${target.message_id}/thread`)).json()) as { thread_id: string };
const t = (await (await fetch(`${base}/api/inbox/threads/${thread.thread_id}`)).json()) as { thread: { messages: { id: string; questions?: { key: string; revision?: number; kind?: string; prompt?: string }[] }[] } };
const q = t.thread.messages.find((m) => m.questions?.length)!;
const answer = await fetch(`${base}/api/inbox/messages/${q.id}/reply`, {
  method: "POST",
  headers: { Origin: base, "Content-Type": "application/json" },
  body: JSON.stringify({ serverSession, words: "Yes, today.", idempotency_key: "roundtrip-1", questions: [{ key: q.questions![0]!.key, revision: q.questions![0]!.revision ?? 1, answer: { v: 1, key: q.questions![0]!.key, kind: q.questions![0]!.kind ?? "single", prompt: q.questions![0]!.prompt ?? "Ship it today?", selected: ["Yes"] } }] }),
});
if (!answer.ok) throw new Error(`answer refused (${answer.status}): ${(await answer.text()).slice(0, 200)}`);
const before = await count(base);
run(candidate, ["inbox", "stop"]);

let after: Awaited<ReturnType<typeof count>> | null = null;
let failure = "";
try {
  base = start(release);
  after = await count(base);
  run(release, ["inbox", "stop"]);
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
}
console.log(JSON.stringify({ candidate: run(candidate, ["--version"]), release: run(release, ["--version"]), before, after, failure: failure || null, dataDir }));
const lost = !after || after.threads < before.threads || after.messages < before.messages || after.answered < before.answered;
if (failure || lost || before.threads === 0 || before.answered === 0) {
  console.error(failure ? `The release did not open the candidate's store: ${failure}` : "The release opened the candidate's store with less in it.");
  process.exit(1);
}
console.log("The release opens the candidate's store with everything in it.");
