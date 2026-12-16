// Made-up load for serve.ts. Args: mode(seed|load) infoFile projectDir seconds
import { readFileSync } from "node:fs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const [mode, infoFile, project, seconds] = process.argv.slice(2);
const info = JSON.parse(readFileSync(infoFile!, "utf8")) as { port: number; token: string; serverSession: string };
const base = `http://127.0.0.1:${info.port}`;
const SESSIONS = 50;
const THREADS = 900;
const session = (i: number) => `ses_scene_${String(i).padStart(3, "0")}`;

if (mode === "seed") {
  const client = new Client({ name: "scene", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  const t = performance.now();
  for (let n = 0; n < THREADS; n++) {
    // Threads 0..449 from the 50 sessions that poll; 450..899 from 50 sessions that ended (never poll).
    const s = n < THREADS / 2 ? session(n % SESSIONS) : session(SESSIONS + (n % SESSIONS));
    const body = n % 3 === 0
      ? `Finished part ${n} of the made-up work. One thing first:\n\n:::question\nShip part ${n} today?\n\n- [ ] Yes\n- [ ] No\n:::`
      : `Merged made-up change ${n}. CI is green. Nothing needs you here; see #${1000 + n}.`;
    const res = (await client.callTool({
      name: "send_message",
      arguments: { project_path: project, agent_session: s, agent_name: "Claude Code", agent_host: "claude-code", subject: `Made-up thread ${n} about a long title for the list`, body },
    })) as { isError?: boolean; content?: unknown };
    const sent = (res as { structuredContent?: { message_id: string } }).structuredContent;
    // The person's reply waits on most ended sessions' threads.
    if (sent && n >= THREADS / 2 && n % 5 !== 0) {
      const r = await fetch(`${base}/api/inbox/messages/${sent.message_id}/reply`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ idempotency_key: `r-${n}`, words: `Go ahead with part ${n}.`, serverSession: info.serverSession }) });
      if (r.status !== 200 && n < THREADS / 2 + 10) console.log("reply", r.status, (await r.text()).slice(0, 200));
      else await r.text();
    }
    if (res.isError) {
      console.log("send failed", JSON.stringify(res.content).slice(0, 300));
      process.exit(1);
    }
  }
  console.log(`seeded ${THREADS} threads in ${Math.round(performance.now() - t)} ms`);
  await client.close();
  process.exit(0);
}

const auth = { "Content-Type": "application/json", Authorization: `Bearer ${info.token}` };
const end = Date.now() + Number(seconds) * 1000;
const startedAt = Date.now() - 3_600_000;
let polls = 0;
let events = 0;
let lists = 0;
let errors = 0;

const pollBody = (s: string) => ({
  session: s,
  host: "claude-code",
  waitMs: 25_000,
  project_path: project,
  started_at: startedAt,
  busy: false,
  idle_since: startedAt,
  send_now: true,
  steer_polls: true,
  rules_changed: true,
  tags: true,
  inbox_off: false,
  auto_reload: true,
  label: `Made-up session ${s}`,
  plugin: { name: "plannotator", version: "0.0.0-dev" },
});

async function poller(i: number) {
  const s = session(i);
  await Bun.sleep(i * 400);
  while (Date.now() < end) {
    try {
      const r = await fetch(`${base}/api/inbox/bridge/poll`, { method: "POST", headers: auth, body: JSON.stringify(pollBody(s)) });
      await r.text();
      polls++;
      if (r.status !== 200) errors++;
    } catch {
      errors++;
      await Bun.sleep(1000);
    }
  }
}

async function stater(i: number) {
  const s = session(i);
  await Bun.sleep(1000 + i * 200);
  while (Date.now() < end) {
    try {
      const r = await fetch(`${base}/api/inbox/bridge/event`, { method: "POST", headers: auth, body: JSON.stringify({ session: s, host: "claude-code", type: "state", busy: false, send_now: true }) });
      await r.text();
      events++;
    } catch {
      errors++;
    }
    await Bun.sleep(10_000);
  }
}

async function coordinator() {
  // A coordinator made on the first thread, as the person's Coordinator button does.
  const rows = (await (await fetch(`${base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string }[] }[] };
  const ids = rows.sections.flatMap((s) => s.threads.map((t) => t.thread_id));
  const r = await fetch(`${base}/api/inbox/coordinators`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ thread_id: ids[0], name: "Made-up coordinator", serverSession: info.serverSession }) });
  console.log("coordinator", r.status, (await r.text()).slice(0, 200));
  while (Date.now() < end) {
    try {
      await (await fetch(`${base}/api/inbox/coordinators`)).text();
    } catch {
      errors++;
    }
    await Bun.sleep(5_000);
  }
}

async function window() {
  const ac = new AbortController();
  fetch(`${base}/api/inbox/events?cursor=0&machines=1`, { signal: ac.signal })
    .then(async (r) => {
      const reader = r.body!.getReader();
      for (;;) if ((await reader.read()).done) break;
    })
    .catch(() => {});
  while (Date.now() < end) {
    try {
      const r = await fetch(`${base}/api/inbox/threads`);
      await r.text();
      lists++;
    } catch {
      errors++;
    }
    await Bun.sleep(5_000);
  }
  ac.abort();
}

await Promise.all([window(), coordinator(), ...Array.from({ length: SESSIONS }, (_, i) => poller(i)), ...Array.from({ length: SESSIONS }, (_, i) => stater(i))]);
console.log(`load done: polls=${polls} events=${events} lists=${lists} errors=${errors}`);
process.exit(0);
