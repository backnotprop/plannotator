// Run after building apps/inbox. See README.md for the two-revision run.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlannotatorDataDir } from "../../packages/shared/data-dir";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { refuseRealDataDir } from "../../tests/helpers/real-data-dir";
import { markTourDecided } from "../../tests/helpers/tour-decided";
import type { InboxCoordinator } from "../../packages/shared/inbox/coordinator-types";

const ordinary = process.argv.includes("--ordinary");
const workers = process.argv.includes("--workers=20") ? 20 : 1000;
const session = (i: number) => "bench-" + i;

async function run(size: string) {
  const dataDir = getPlannotatorDataDir();
  if (dataDir !== join(process.env.HOME!, "data")) throw new Error("Expected scratch data directory");
  refuseRealDataDir(dataDir, "inbox-bench");
  const { InboxStore } = await import("../../packages/shared/inbox/store");
  const { startInboxServer } = await import("../../packages/server/inbox");
  const { INBOX_BRIDGE_POLL_PATH } = await import("../../packages/shared/inbox/connection");
  const htmlContent = await Bun.file("apps/inbox/dist/index.html").text();
  const root = join(dataDir, "harbor");
  mkdirSync(root, { recursive: true });
  markTourDecided(dataDir);
  const now = Date.now();
  let clock = now - 90_000;
  const store = InboxStore.open(dataDir, { now: () => new Date(clock += 3) });
  const project = store.ensureProject({ name: "harbor", root });
  function thread(i: number, title: string, messages: number) {
    const author = { kind: "agent", host: "pi", session: session(i), name: null } as const;
    let id: string | null = null;
    for (let m = 1; m <= messages; m++) {
      const { message } = store.sendMessage({
        author, project_id: project.id, subject: id ? null : title, reply_to: id, thread: null,
        body: "Checked **" + title + "**, pass " + m + ".\n\nThe preview is ready. I’ll check the layout in the next build.",
      });
      id ??= message.id;
    }
    return { id: id!, author };
  }
  const chat = ordinary ? null : thread(0, "Release desk", 1);
  const coordinator: InboxCoordinator | null = chat ? {
    id: "coo_01KBZ0000000000000000000AB", thread_id: chat.id, created_at: new Date(clock).toISOString(), name: "Release desk", managed: [],
  } : null;
  // In an ordinary Inbox the probe is itself the final worker's thread.
  const others = ordinary ? workers - 1 : workers;
  for (let i = 1; i <= others; i++) {
    const { id, author } = thread(i, "Review change " + i, 20);
    store.setThreadSteps({ thread_id: id, agent: author, steps: [
      { step: "Review layout", status: "doing" }, { step: "Verify build", status: "todo" },
    ] });
    coordinator?.managed.push({ thread_id: id, how: "adopted", from_message_id: null, added_at: new Date(clock).toISOString() });
  }
  // Managed threads are hidden from the main list. Give the last worker one ordinary conversation too.
  const probe = thread(workers, "Preview changes", 20);
  store.setThreadSteps({ thread_id: probe.id, agent: probe.author, steps: [
    { step: "Review layout", status: "doing" }, { step: "Verify build", status: "todo" },
  ] });
  if (coordinator) writeFileSync(join(dataDir, "inbox", "coordinators.json"), JSON.stringify({ v: 1, coordinators: [coordinator] }));
  // Hold only the session clock still. Each mock connection polls once and stays live without background traffic.
  const server = await startInboxServer({ dataDir, htmlContent, phones: false, binaryPath: null, sessionsNow: () => now });
  try {
    const origin = "http://127.0.0.1:" + server.port;
    for (let i = ordinary ? 1 : 0; i <= workers; i++) {
      const poll = await fetch(origin + INBOX_BRIDGE_POLL_PATH, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + server.token },
        body: JSON.stringify({ session: session(i), host: "pi", waitMs: 0 }),
      });
      if (!poll.ok) throw new Error(await poll.text());
      await poll.text();
    }
    const list = await (await fetch(origin + "/api/inbox/threads?grid=1")).json();
    const coordinators = ordinary ? null : await (await fetch(origin + "/api/inbox/coordinators", { headers: { "Sec-Fetch-Site": "same-origin" } })).json();
    const group = list.agents[0];
    // Projects supplies the workers beyond the sidebar. With Projects off,
    // validate every ordinary row, the total agent count and each returned session.
    const returned = [...group.agents, ...(group.past_cap ?? [])];
    const live = new Set(returned.filter(agent => agent.live).map(agent => agent.session));
    const expected = ordinary ? workers : workers + 1;
    const rows = list.sections.flatMap((section: { threads: unknown[] }) => section.threads).length;
    const managed = coordinators?.coordinators?.[0]?.managed.length;
    const complete = ordinary ? rows === workers : live.size === expected && managed === workers;
    if (!complete || group.total !== expected || !live.size || live.size !== returned.length) {
      throw new Error(JSON.stringify({ total: group.total, live: live.size, rows, managed }));
    }
    console.log("Fixture ready", size, expected, ordinary ? "ordinary threads" : "sessions including coordinator");
    await Bun.sleep(1000);
    const fixture = {
      size, navigationOnly: process.argv.includes("--navigation-only"), origin, chat: chat?.id,
      probe: probe.id, probeSession: probe.author.session,
      sessions: Object.fromEntries((coordinator?.managed ?? []).map((row, i) => [row.thread_id, session(i + 1)])),
    };
    const browser = Bun.spawn([process.env.BENCH_NODE!, process.env.BENCH_WINDOW || "scripts/inbox-bench/window.ts"], {
      stdin: new TextEncoder().encode(JSON.stringify(fixture)), stdout: "inherit", stderr: "inherit", windowsHide: true,
    });
    if (await browser.exited !== 0) throw new Error("Failed " + size + " run");
  } finally {
    server.stop();
  }
}

if (import.meta.main) {
  
  if (process.argv[2] === "--sandbox") {
    if (process.env.PLANNOTATOR_TEST_SANDBOX !== process.env.HOME) throw new Error("Missing scratch home");
    await run(process.argv[3]!);
  } else {
    const node = Bun.which("node");
    if (!node) throw new Error("Node 24 required");
    for (const size of (process.env.BENCH_SIZES || "desktop,phone").split(",")) {
      const home = mkdtempSync(join(tmpdir(), "inbox-bench-"));
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "--sandbox", size, ...process.argv.slice(2)], {
          windowsHide: true, stdout: "inherit", stderr: "inherit",
          env: {
            HOME: home, PLANNOTATOR_TEST_SANDBOX: home, PATH: "/usr/bin:/bin", BENCH_NODE: node, PLANNOTATOR_DATA_DIR: join(home, "data"),
            PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: ordinary ? "" : "coordinator",
            PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_PHONES: "0",
            PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_INBOX_NOTES: "0", NO_ANON_PING: "1",
            PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
            BENCH_CPU: process.env.BENCH_CPU ?? "", BENCH_LAYOUT: process.env.BENCH_LAYOUT ?? "", BENCH_WINDOW: process.env.BENCH_WINDOW ?? "", ROUTE: process.env.ROUTE ?? "", TARGET: process.env.TARGET ?? "", REPS: process.env.REPS ?? "",
          },
        });
        if (await child.exited !== 0) throw new Error("Benchmark failed");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  }
}
