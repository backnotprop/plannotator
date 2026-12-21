import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { seedPerfInbox } from "../../scripts/inbox-perf/seed";
import { startInboxServer, type InboxServer } from "./inbox";

process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-trace-")));
let server: InboxServer | null = null;
afterAll(() => {
  server?.stop();
  rmSync(root, { recursive: true, force: true });
});

const failing = async () => ({ stdout: "", stderr: "error connecting to api.github.com", exitCode: 1 });

test("trace thread reads", async () => {
  const manifest = await seedPerfInbox({ out: join(root, "seed"), preset: (process.env.TRACE_PRESET as "medium") ?? "medium" });
  console.log(JSON.stringify(manifest.counts));
  server = await startInboxServer({ dataDir: manifest.dataDir, refRunner: failing as never, threadCache: { maxThreads: 300, maxBytes: 64 * 1024 * 1024, idleMs: 600_000 } });
  const cache = server.store.kept().cache as unknown as { load: (id: string) => void; evictAll(): void; stats(): { reads: number } };
  const stacks = new Map<string, number>();
  let phase = "start";
  const phases = new Map<string, number>();
  const orig = (cache as any).load.bind(cache);
  (cache as any).load = (id: string) => {
    phases.set(phase, (phases.get(phase) ?? 0) + 1);
    const frames = (new Error().stack ?? "").split("\n").slice(2, 14).map((l) => l.trim().replace(/\(.*\/packages\//, "(").replace(/^at /, "")).filter((l) => !/thread-cache|InboxRecordView/.test(l));
    const key = `${phase} | ${frames.slice(0, 7).join(" < ")}`;
    stacks.set(key, (stacks.get(key) ?? 0) + 1);
    return orig(id);
  };
  const get = async (path: string) => {
    const t = performance.now();
    const r = await fetch(`${server!.url}${path}`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    await r.text();
    return { status: r.status, ms: Math.round(performance.now() - t) };
  };
  const step = async (name: string, path: string, wait = 300) => {
    cache.evictAll();
    phase = name;
    const r = await get(path);
    await new Promise((resolve) => setTimeout(resolve, wait));
    console.log(name, path, r.status, `${r.ms} ms`, "reads", phases.get(name) ?? 0);
  };
  await step("list", "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1", 3000);
  await step("list2", "/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1", 3000);
  await step("listAll", "/api/inbox/threads?archived=include");
  await step("agents", "/api/inbox/agents");
  await step("cards", "/api/inbox/cards");
  await step("projects", "/api/inbox/projects");
  await step("initiatives", "/api/inbox/initiatives");
  await step("decisions", "/api/inbox/decisions");
  await step("approvals", "/api/inbox/approvals");
  await step("reviews", "/api/inbox/reviews");
  await step("scheduled", "/api/inbox/scheduled");
  await step("pulls", "/api/inbox/pulls");
  await step("settings", "/api/inbox/settings");
  await step("swarm", "/api/inbox/swarm");
  await step("looks", "/api/inbox/looks");
  await step("capabilities", "/api/inbox/capabilities");
  await step("tidy", "/api/inbox/tidy");
  await step("archived", "/api/inbox/threads/archived");
  await step("idle", "/api/inbox/health", 5000);
  const sorted = [...stacks].sort((a, b) => b[1] - a[1]);
  for (const [key, n] of sorted.slice(0, 60)) console.log(String(n).padStart(6), key);
  expect(true).toBe(true);
}, 600_000);
