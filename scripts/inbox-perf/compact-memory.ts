/**
 * What one compaction child takes, on a made-up project shaped like a real one (counts read off a real Inbox: about
 * 40,000 messages in 1,400 threads, a few of them over 2,000 messages, 375 agent sessions with up to 80 in one thread,
 * 1.7 lines per message, 9 per question), written through the store's own writes.
 *
 *   bun scripts/inbox-perf/compact-memory.ts make 130 /tmp/compact-130     (40, 40-agents or 130; a new folder)
 *   bun scripts/inbox-perf/compact-memory.ts run /tmp/compact-130          (the real child: peak memory, time, answer)
 *   bun scripts/inbox-perf/compact-memory.ts stages /tmp/compact-130       (Linux: the peak of each stage in one process)
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compactProject, type InboxCompactResult } from "../../packages/shared/inbox/store-log/compact";
import { InboxStore } from "../../packages/shared/inbox/store";
import { COLLECT_EVERY_BYTES, collectPast, runInboxCompactCommand } from "../../packages/server/inbox-compact";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";

/** `long`: the longest threads as [messages, agent sessions]; the rest are short, one to three sessions each. */
const SHAPES: Record<string, { threads: number; messages: number; sessions: number; questions: number; long: [number, number][] }> = {
  "40": { threads: 210, messages: 13_000, sessions: 175, questions: 1_000, long: [[1_190, 1], [1_086, 5], [764, 5], [728, 4], [667, 4]] },
  "40-agents": { threads: 210, messages: 13_000, sessions: 175, questions: 1_000, long: [[1_800, 80], [1_100, 44], [764, 12], [728, 4], [667, 4]] },
  "130": { threads: 1_390, messages: 40_000, sessions: 375, questions: 6_300, long: [[2_383, 9], [2_244, 3], [1_124, 44], [866, 12], [784, 8], [732, 1], [520, 80], [518, 1], [505, 11]] },
};
const NOW = new Date("2027-01-01T00:00:00.000Z");

function randomOf(seed: number) {
  let s = seed;
  return () => ((s = (Math.imul(s, 1_103_515_245) + 12_345) & 0x7fffffff) / 0x7fffffff);
}

function make(name: string, dataDir: string): void {
  const shape = SHAPES[name];
  if (!shape) throw new Error(`make ${Object.keys(SHAPES).join("|")}`);
  refuseRealDataDir(dataDir, "scripts/inbox-perf/compact-memory.ts");
  if (existsSync(dataDir)) throw new Error(`${dataDir} exists`);
  mkdirSync(dataDir, { recursive: true });
  const random = randomOf(11);
  const store = InboxStore.open(dataDir, { now: () => NOW });
  const project = store.ensureProject({ name: "app", root: join(dataDir, "app") });
  const agents = Array.from({ length: shape.sessions }, (_, i) => ({ kind: "agent" as const, host: (["claude-code", "codex", "opencode"] as const)[i % 3]!, session: `ses_${i}_${"abcdef"[i % 6]}`, name: null }));
  const words = "the store reads every line once and keeps only the newest record of each message so a thread opens without reading the file again".split(" ");
  const prose = (bytes: number) => {
    let out = "";
    while (out.length < bytes) out += `${words[Math.floor(random() * words.length)]}${random() < 0.08 ? ".\n\n" : " "}`;
    return out;
  };
  // Median about 500 bytes, one in ten over 3 KB, one in a hundred over 8 KB; code in one of four, a picture in one of ten.
  const body = () => {
    const size = Math.min(40_000, Math.round(500 * Math.exp(1.35 * Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random()))));
    const code = random() < 0.25 ? `\n\n\`\`\`ts\nexport function part(id: string) {\n  return "${prose(Math.min(size, 600)).replace(/\s+/g, " ")}";\n}\n\`\`\`` : "";
    const picture = random() < 0.1 ? `\n\n![The window after the change](${join(dataDir, "app", `shot-${Math.floor(random() * 1e6)}.png`)})` : "";
    return `${random() < 0.15 ? "Done — it’s in. " : "Done. "}${prose(Math.max(40, size))}${code}${picture}`;
  };
  const short = shape.threads - shape.long.length;
  const weights = Array.from({ length: short }, () => Math.exp(1.3 * Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random())));
  const left = shape.messages - shape.long.reduce((n, [messages]) => n + messages, 0);
  const total = weights.reduce((a, b) => a + b, 0);
  const plan = [...shape.long.map(([messages, sessions]) => ({ messages, sessions })), ...weights.map((w) => ({ messages: Math.max(1, Math.round((w / total) * left)), sessions: 1 + Math.floor(random() * random() * 3.5) }))];
  const threads = plan.map((t, i) => ({ ...t, i, root: "", last: "", by: agents[0]!, sent: 0, agents: Array.from({ length: t.sessions }, (_, n) => agents[(i * 7 + n) % agents.length]!) }));
  let key = 0;
  let asked = 0;
  // Threads grow side by side, as they do when many agents write at once.
  const open = [...threads];
  let written = 0;
  while (open.length > 0) {
    const at = Math.floor(random() * Math.min(open.length, 24));
    const thread = open[at]!;
    const author = thread.agents[thread.sent % thread.agents.length]!;
    if (thread.sent > thread.agents.length && random() < 0.2) {
      const reply = store.sendReply(thread.last, { words: prose(120), idempotency_key: `k${key++}` }).reply;
      store.recordDelivery(reply.id, { host: thread.by.host, session: thread.by.session });
      store.markAgentChecked(thread.root);
    } else {
      const question = asked < shape.questions * ((written + 1) / shape.messages);
      const text = question ? `${body()}\n\n:::question\nShip part ${asked}?\n\n- [ ] Yes\n- [ ] No\n- [ ] Later\n:::` : body();
      const sent = store.sendMessage({ project_id: project.id, author, body: text, subject: thread.root ? null : `Part ${thread.i} of the work`, reply_to: thread.root || undefined }).message;
      thread.root ||= sent.id;
      thread.last = sent.id; thread.by = author;
      if (question) {
        asked++;
        const q = store.questionsOf(sent.id)[0]!;
        const note = "looks fine but run the migration on staging first please";
        let revision = q.revision;
        for (let end = 8; end <= note.length; end += 8) revision = store.savePicks(sent.id, [{ key: q.key, revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"], note: note.slice(0, end) } }])[0]!.revision;
        if (random() < 0.9) store.sendReply(sent.id, { questions: [{ key: q.key, revision }], idempotency_key: `k${key++}` });
      }
    }
    if (random() < 0.8) store.markSeen(thread.root);
    written++;
    if (++thread.sent >= thread.messages) open.splice(at, 1);
  }
  const file = (kind: string) => statSync(join(dataDir, "inbox", "projects", project.key, `${kind}.jsonl`)).size;
  console.log(JSON.stringify({ shape: name, messagesMb: mb(file("messages")), questionsMb: mb(file("questions")), messages: store.threadIds("all").reduce((n, id) => n + store.threadMessageIds(id).length, 0) }));
}

const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
const status = (name: string) => mb(Number(new RegExp(`${name}:\\s+(\\d+) kB`).exec(readFileSync("/proc/self/status", "utf8"))?.[1] ?? 0) * 1024);
const peak = () => (existsSync("/proc/self/status") ? status("VmHWM") : mb(process.resourceUsage().maxRSS));

function jobOf(dataDir: string) {
  const store = InboxStore.open(dataDir, { now: () => NOW });
  const snapshot = store.logCompaction()!.snapshot(store.allProjects()[0]!)!;
  return { snapshot, now: NOW.toISOString(), pid: process.pid, version: "dev" };
}

const [mode, a, b] = process.argv.slice(2);
if (mode === "make") make(a!, resolve(b!));
else if (mode === "job") console.log(JSON.stringify(jobOf(resolve(a!))));
else if (mode === "inbox-compact") {
  const code = await runInboxCompactCommand();
  process.stderr.write(`peak=${peak()}`);
  process.exit(code);
} else if (mode === "run") {
  const self = (args: string[], input?: string) => Bun.spawnSync([process.execPath, resolve(import.meta.path), ...args], { stdin: input ? Buffer.from(input) : "ignore", stdout: "pipe", stderr: "pipe" });
  const job = self(["job", resolve(a!)]).stdout.toString();
  const started = performance.now();
  const child = self(["inbox-compact"], job);
  const seconds = Math.round((performance.now() - started) / 100) / 10;
  if (child.exitCode !== 0) console.log(JSON.stringify({ exit: child.exitCode, signal: child.signalCode, seconds, stderr: child.stderr.toString().slice(-500) }));
  else {
    const result = JSON.parse(child.stdout.toString()) as InboxCompactResult;
    console.log(JSON.stringify({ peakMb: Number(/peak=(\d+)/.exec(child.stderr.toString())?.[1]), seconds, same: result.same, files: result.compacted.map((f) => ({ file: f.path.split("/").pop(), fromMb: mb(f.bytes), toMb: mb(f.keptBytes) })) }));
    for (const file of result.compacted) rmSync(file.temp, { force: true });
  }
} else if (mode === "stages") {
  // Linux gives a process its peak memory anew when 5 is written to clear_refs.
  let from = performance.now();
  const stage = (name: string) => {
    console.log(JSON.stringify({ stage: name, peakMb: peak(), nowMb: status("VmRSS"), seconds: Math.round((performance.now() - from) / 100) / 10 }));
    writeFileSync("/proc/self/clear_refs", "5");
    from = performance.now();
  };
  const job = jobOf(resolve(a!));
  stage("open");
  const collect = collectPast(COLLECT_EVERY_BYTES);
  const result = compactProject(job, {
    between: (now) => {
      if (now) stage("plan, copies, first replay and read");
      collect(now);
    },
  });
  stage("second replay and read");
  console.log(JSON.stringify({ same: result.same }));
  for (const file of result.compacted) rmSync(file.temp, { force: true });
} else throw new Error("make | run | stages");
