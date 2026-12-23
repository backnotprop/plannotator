/**
 * The `coordinator` switch turned on here while a linked computer is quiet: its rows are read again with Grid's fields
 * (`grid=1`), so the coordinator's Threads panel shows that computer's step counts ("1/3") at once, Grid off on both.
 * Two real Inboxes linked one way; nothing changes on the far computer after the switch moves, so only the switch's own
 * redial (inbox.ts `saveExperimental` -> machines.gridChanged) can bring the counts.
 *
 * What this catches: the switch's redial dropped (the counts wait for the next change on the other computer, which on a
 * quiet one may be hours), or a switch turned off still leaving Grid's fields on this window's read of those rows.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { waitFor } from "../../tests/helpers/inbox-world";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

type Json = Record<string, any>;

function scriptedTailscale(): TailscaleRunner {
  const serve = new Map<number, string>();
  return (args) => {
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[1] === "status") {
      if (serve.size === 0) return ok("{}");
      const TCP = Object.fromEntries([...serve.keys()].map((p) => [String(p), { HTTPS: true }]));
      const Web = Object.fromEntries([...serve].map(([p, proxy]) => [`studio.tail0000.ts.net:${p}`, { Handlers: { "/": { Proxy: proxy } } }]));
      return ok(JSON.stringify({ TCP, Web }));
    }
    const httpsPort = Number(/--https=(\d+)/.exec(args.join(" "))![1]);
    if (args.includes("off")) {
      serve.delete(httpsPort);
      return ok();
    }
    serve.set(httpsPort, args.at(-1)!);
    return ok(`Available within your tailnet:\n\nhttps://studio.tail0000.ts.net:${httpsPort}/\n|-- proxy ${args.at(-1)}\n`);
  };
}

const envWas = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME, experimental: process.env.PLANNOTATOR_EXPERIMENTAL, data: process.env.PLANNOTATOR_DATA_DIR };
let root = "";
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-coordinator-steps-redial-")));
  process.env.PLANNOTATOR_TEST_SANDBOX = root;
  process.env.HOME = join(root, "home");
  process.env.PLANNOTATOR_DATA_DIR = join(root, "config");
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  mkdirSync(process.env.HOME, { recursive: true });
  mkdirSync(process.env.PLANNOTATOR_DATA_DIR, { recursive: true });
});
afterAll(() => {
  for (const [name, was] of [["PLANNOTATOR_TEST_SANDBOX", envWas.sandbox], ["HOME", envWas.home], ["PLANNOTATOR_EXPERIMENTAL", envWas.experimental], ["PLANNOTATOR_DATA_DIR", envWas.data]] as const) {
    if (was === undefined) delete process.env[name];
    else process.env[name] = was;
  }
  rmSync(root, { recursive: true, force: true });
});

const at = (port: number) => `http://127.0.0.1:${port}`;
const own = (port: number) => ({ Origin: at(port), "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" });
const dataDir = (name: string) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), "{}");
  return dir;
};

test("turning the coordinator on while linked brings a quiet linked computer's step counts at once; off takes them away", async () => {
  // Studio's switch follows config.json (its Settings save); Laptop's is held off by its option, so the save moves only Studio's.
  const studio: InboxServer = await startInboxServer({ dataDir: dataDir("studio"), binaryPath: null, phones: false, tailscale: scriptedTailscale() });
  const laptop: InboxServer = await startInboxServer({ dataDir: dataDir("laptop"), binaryPath: null, phones: false, tailscale: scriptedTailscale(), coordinator: false });
  try {
    // Laptop's worker and its checklist, all written before the link: after it, nothing happens on Laptop.
    const folder = join(root, "ledger");
    mkdirSync(folder, { recursive: true });
    const project = laptop.store.ensureProject({ name: "ledger", root: folder });
    const author = { kind: "agent" as const, host: "claude-code", session: "ses_worker", name: "Claude Code" };
    const worker = laptop.store.sendMessage({ project_id: project.id, author, subject: "Fix the rounding", body: "Looking at the rounding.", wakes: true }).message;
    laptop.store.setThreadSteps({ thread_id: worker.thread_id, agent: author, steps: ["Find it", "Fix it", "Test it"].map((step, i) => ({ step, status: i < 1 ? "done" : "todo" })) });

    const offered = (await (await fetch(`${at(laptop.port)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as Json;
    const linked = await fetch(`${at(studio.port)}/api/inbox/machines/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ link: offered.link, address: at(laptop.port), back: at(studio.port) }) });
    expect(linked.status).toBe(201);

    // Studio's window read as the coordinator's Threads panel makes it (grid=1, merged).
    const row = async () => {
      const list = (await (await fetch(`${at(studio.port)}/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1&grid=1`, { headers: own(studio.port) })).json()) as Json;
      return (list.sections as Json[]).flatMap((section) => section.threads as Json[]).find((r) => r.thread_id === worker.thread_id) ?? null;
    };
    const count = async () => {
      const r = await row();
      return r?.steps_progress ? `${r.steps_progress.done}/${r.steps_progress.total}` : null;
    };
    await waitFor("Laptop's worker on Studio", async () => (await row()) !== null, 15_000);
    // Grid and the coordinator off on Studio: no counts (its link did not ask for them).
    expect(await count()).toBeNull();

    const save = (on: boolean) => fetch(`${at(studio.port)}/api/inbox/settings`, { method: "POST", headers: own(studio.port), body: JSON.stringify({ serverSession: studio.serverSession, experimental: { coordinator: on } }) });
    expect((await save(true)).status).toBe(200);
    await waitFor("Laptop's step count on Studio once its coordinator is on", async () => (await count()) === "1/3", 5_000);

    expect((await save(false)).status).toBe(200);
    await waitFor("the count gone once it is off", async () => (await count()) === null, 5_000);
  } finally {
    studio.stop();
    laptop.stop();
  }
}, 60_000);
