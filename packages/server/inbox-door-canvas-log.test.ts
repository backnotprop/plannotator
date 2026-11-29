/**
 * A linked machine's canvas save and Undo through the device door (inbox-devices.ts `claim`, `logs: "rev"`), in
 * process: the window's handler is the real canvas routes (inbox-canvas.ts) on a stand-in store in a temp folder.
 * What regresses: the canvas, words and all, written to the door's command log (inbox/device-commands.jsonl), which is
 * appended to and never compacted, on every Undo, and on a save whenever the window was behind; a replay under the
 * same key run again instead of answered. No Inbox.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_DEVICE_COMMANDS_FILE } from "@plannotator/shared/inbox/devices";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { commitCanvas, readCanvasScene } from "@plannotator/shared/inbox/canvas/store";
import { createInboxCanvas } from "./inbox-canvas";
import { createInboxDevices } from "./inbox-devices";

type Json = Record<string, any>;
const THREAD = "msg_T1";
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function door() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-door-canvas-log-"));
  roots.push(dataDir);
  const store = { dir: dataDir, message: (id: string) => (id === THREAD ? { thread_id: THREAD } : null), onDeletion: () => () => {} } as never;
  const canvas = createInboxCanvas({
    store,
    serverSession: "0".repeat(32),
    json: (data, status) => Response.json(data, { status: status ?? 200 }),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    sessionMismatch: () => null,
  });
  const handed: string[] = [];
  const devices = createInboxDevices({
    dataDir,
    serverSession: "0".repeat(32),
    port: () => 1,
    registry: () => ({ v: 1, pid: process.pid, port: 1, url: "", version: "dev", token: "t".repeat(64), serverSession: "0".repeat(32), startedAt: "" }),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    dispatch: async (req) => {
      const url = new URL(req.url);
      handed.push(url.pathname);
      return (await canvas.route(req, url.pathname)) ?? Response.json({ ok: true });
    },
  });
  const pairUrl = new URL("http://127.0.0.1/api/inbox/device/pair");
  const machine = (await (await devices.door(new Request(pairUrl, { method: "POST", body: JSON.stringify({ name: "MacBook", platform: "machine", secret: devices.machineDoor.openMachineOffer().secret }) }), pairUrl)).json()) as Json;
  const post = async (route: string, body: Json) => {
    const url = new URL(`http://127.0.0.1/api/inbox/device/${route}`);
    const answer = await devices.door(new Request(url, { method: "POST", headers: { Authorization: `Bearer ${machine.token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) }), url);
    return { status: answer.status, body: (await answer.json()) as Json, replayed: answer.headers.get("Idempotent-Replayed") };
  };
  const logFile = join(inboxDir(dataDir), INBOX_DEVICE_COMMANDS_FILE);
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  const lines = () => log().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Json);
  return { dataDir, canvas, handed, post, log, lines };
}

const agent = { kind: "agent" as const, name: "Agent", key: "a" };

describe("a linked machine's canvas writes keep no drawing in the command log", () => {
  test("an Undo and a save from a window that was behind: the log holds their status and rev, never an element or its words", async () => {
    const d = await door();
    const secret = "Ada Novak's refund ledger";
    const first = await d.canvas.apply(THREAD, agent, 0, [{ add: "box", text: secret }]);
    const second = await d.canvas.apply(THREAD, agent, first.rev, [{ add: "note", text: `${secret}, reconciled`, below: secret }]);
    expect(second.ok).toBe(true);
    // The Undo's own answer holds the canvas; its line in the log does not.
    const undone = await d.post(`threads/${THREAD}/canvas/undo`, { rev: second.rev, idempotency_key: "undo-1" });
    expect(undone.status).toBe(200);
    expect(JSON.stringify(undone.body.scene)).toContain(secret);
    // A save from a window a step behind: answered with the merged canvas, which the log does not keep either.
    const mine = { id: "personTx1", type: "text", x: 0, y: 400, width: 200, height: 25, text: `${secret} (the person's)`, originalText: `${secret} (the person's)`, version: 1, versionNonce: 1 };
    const saved = await d.post(`threads/${THREAD}/canvas`, { scene: { elements: [mine] }, have: first.rev, partial: true, idempotency_key: "save-1" });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body.scene)).toContain(secret);
    expect(readCanvasScene(d.dataDir, THREAD).elements.some((e) => e.id === "personTx1")).toBe(true);
    expect(d.lines().map((line) => [line.path, line.status, line.body])).toEqual([
      [`/api/inbox/device/threads/${THREAD}/canvas/undo`, 200, { rev: undone.body.rev, kept_count: 0 }],
      [`/api/inbox/device/threads/${THREAD}/canvas`, 200, { rev: saved.body.rev }],
    ]);
    expect(d.log()).not.toContain("Ada Novak");
    // A second copy under its key is answered from the log, not run again: its status and rev.
    const again = await d.post(`threads/${THREAD}/canvas/undo`, { rev: second.rev, idempotency_key: "undo-1" });
    expect([again.status, again.replayed, again.body]).toEqual([200, "true", { rev: undone.body.rev, kept_count: 0 }]);
    expect(d.handed.filter((path) => path.endsWith("/undo")).length).toBe(1);
  });

  test("a replayed Undo answers what the first one said (already undone, how many of the person's were kept), still with no words", async () => {
    const d = await door();
    const secret = "Bob Tully's payroll run";
    const first = await d.canvas.apply(THREAD, agent, 0, [{ add: "box", text: secret }]);
    const moved = await d.canvas.apply(THREAD, agent, first.rev, [{ move: secret, at: [600, 0] }]);
    expect(moved.ok).toBe(true);
    // The person moves the box again since: their place is kept by the Undo.
    const scene = readCanvasScene(d.dataDir, THREAD);
    for (const e of scene.elements) if (e.type === "rectangle") Object.assign(e, { x: 900, y: 300, version: (e.version ?? 1) + 1, versionNonce: 7 });
    commitCanvas(d.dataDir, THREAD, scene, { kind: "person" }, new Date());
    const undone = await d.post(`threads/${THREAD}/canvas/undo`, { rev: moved.rev, idempotency_key: "undo-kept" });
    expect([undone.status, undone.body.kept_count]).toEqual([200, 1]);
    expect(JSON.stringify(undone.body.kept)).toContain("Bob Tully");
    const replay = await d.post(`threads/${THREAD}/canvas/undo`, { rev: moved.rev, idempotency_key: "undo-kept" });
    expect([replay.replayed, replay.body]).toEqual(["true", { rev: undone.body.rev, kept_count: 1 }]);
    // A second press on the same change: already undone, and so is its replay.
    const twice = await d.post(`threads/${THREAD}/canvas/undo`, { rev: moved.rev, idempotency_key: "undo-again" });
    expect(twice.body.already).toBe(true);
    const twiceAgain = await d.post(`threads/${THREAD}/canvas/undo`, { rev: moved.rev, idempotency_key: "undo-again" });
    expect([twiceAgain.replayed, twiceAgain.body]).toEqual(["true", { rev: twice.body.rev, already: true }]);
    expect(d.log()).not.toContain("Bob Tully");
  });
});
