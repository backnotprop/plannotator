/**
 * The `coordinator` experimental switch on a running Inbox (docs/agent-guides/inbox-coordinator.md). Off (the
 * default) it adds nothing: its three routes answer the plain 404 a route that does not exist answers, and no file is
 * written. On, a window makes a coordinator of a thread the person started with a launched agent, and every window's
 * stream hears `event: coordinators`; an agent's bare call is refused. What regresses if this fails: a hidden switch
 * that leaks routes or a file while off, or one that is not wired into the Inbox at all. Every test runs under its own
 * temp data dir; nothing is launched (the launched root is written to the store as a Send writes it).
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const envBefore = { data: process.env.PLANNOTATOR_DATA_DIR, experimental: process.env.PLANNOTATOR_EXPERIMENTAL };

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (envBefore.data === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = envBefore.data;
  if (envBefore.experimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = envBefore.experimental;
});

/** The names of the frames a window's stream carries, read as they come. */
function frameNames(response: Response) {
  const names: string[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const done = (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const event = /^event: (.+)$/m.exec(buffer.slice(0, cut))?.[1];
        buffer = buffer.slice(cut + 2);
        if (event) names.push(event);
      }
    }
  })();
  return { names, stop: async () => (await reader.cancel().catch(() => {}), await done) };
}

async function until(ready: () => boolean): Promise<void> {
  const end = Date.now() + 5_000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

test("coordinator off adds nothing; on, a window makes one and its stream hears it; an agent's call is refused", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-coordinator-off-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_EXPERIMENTAL;
  const folder = join(root, "ledger");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir, binaryPath: null });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const file = join(dataDir, "inbox", "coordinators.json");

  const project = server.store.ensureProject({ name: "ledger", root: folder });
  const chat = server.store.startPersonThread({
    project_id: project.id,
    body: "Keep the release moving.",
    to: { host: "claude-code", session: "launch:lch_test" },
    idempotency_key: "coordinator-off-1",
    launch: { id: "lch_test", agent: "claude-code", session_ref: null, folder, scratch: false, started_at: new Date().toISOString() },
  }).message;

  const window = { Origin: base, "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json" };
  const make = (headers: Record<string, string>, body: Record<string, unknown>) => fetch(`${base}/api/inbox/coordinators`, { method: "POST", headers, body: JSON.stringify(body) });
  const end = `${base}/api/inbox/coordinators/coo_01KBZ0000000000000000000AB/end`;

  // Off: the plain 404, from the window too, and nothing written.
  expect((await fetch(`${base}/api/inbox/coordinators`, { headers: window })).status).toBe(404);
  expect((await make(window, { thread_id: chat.thread_id, serverSession: server.serverSession })).status).toBe(404);
  expect((await fetch(end, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession }) })).status).toBe(404);
  // The window's other writes, and the trial's temporary dev route, are not there either.
  for (const action of ["instructions", "settings", "flags", "dev-set"]) {
    const res = await fetch(end.replace(/end$/, action), { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, instructions: "x", summary: "x" }) });
    expect(res.status).toBe(404);
  }
  expect(existsSync(file)).toBe(false);
  // Nor is the switch named in the settings answer (the window's, a cloud agent's) or a save's answer.
  const settings = async () => ((await (await fetch(`${base}/api/inbox/settings`)).json()) as { experimental: Record<string, unknown> }).experimental;
  expect("coordinator" in (await settings())).toBe(false);
  const saved = await fetch(`${base}/api/inbox/settings`, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, experimental: { grid: true } }) });
  expect(saved.status).toBe(200);
  expect("coordinator" in ((await saved.json()) as { experimental: Record<string, unknown> }).experimental).toBe(false);

  process.env.PLANNOTATOR_EXPERIMENTAL = "coordinator";
  expect((await settings()).coordinator).toEqual({ on: true, env: true });
  const stream = frameNames(await fetch(`${base}/api/inbox/events?window=w-coordinator-1`, { headers: { "Sec-Fetch-Site": "same-origin" } }));
  try {
    await until(() => stream.names.includes("hello"));
    // An agent's bare call: refused, nothing written.
    expect((await make({ "Content-Type": "application/json" }, { thread_id: chat.thread_id })).status).toBe(403);
    expect(existsSync(file)).toBe(false);
    const listed = (await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: unknown[] };
    expect(listed.coordinators).toEqual([]);

    const made = await make(window, { thread_id: chat.thread_id, serverSession: server.serverSession });
    expect(made.status).toBe(200);
    expect(((await made.json()) as { coordinator: { thread_id: string } }).coordinator.thread_id).toBe(chat.thread_id);
    expect(existsSync(file)).toBe(true);
    await until(() => stream.names.includes("coordinators"));
    // On, the person's instructions save through the window and are refused to an agent's bare call.
    const id = ((await (await fetch(`${base}/api/inbox/coordinators`, { headers: window })).json()) as { coordinators: { id: string }[] }).coordinators[0]!.id;
    const instructions = `${base}/api/inbox/coordinators/${id}/instructions`;
    expect((await fetch(instructions, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ instructions: "Mine" }) })).status).toBe(403);
    const saved = await fetch(instructions, { method: "POST", headers: window, body: JSON.stringify({ serverSession: server.serverSession, instructions: "Propose first." }) });
    expect(((await saved.json()) as { coordinator: { instructions: { text: string } } }).coordinator.instructions.text).toBe("Propose first.");
  } finally {
    await stream.stop();
  }
});
