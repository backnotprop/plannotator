/**
 * The Inbox's client of a Herdr server (inbox-herdr.ts), against a stand-in socket in a temp folder (no Herdr runs).
 * What regresses if these fail: an agent mid-turn or in front of the person read as closable, a pane closed on a
 * socket that is not this person's, or a Herdr that does not answer taken for "nothing there".
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxHerdr } from "./inbox-herdr";

const undo: (() => void)[] = [];
afterEach(() => {
  for (const one of undo.splice(0)) one();
});

/** One JSON line in, one out, as Herdr's protocol 22 does. `answer` null: it never answers. */
function herdr(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const dir = mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "fake-herdr-"));
  const path = join(dir, "herdr.sock");
  const calls: [string, unknown][] = [];
  const server: Server = createServer((socket) => {
    socket.on("data", (chunk) => {
      const { id, method, params } = JSON.parse(String(chunk)) as { id: string; method: string; params: Record<string, unknown> };
      calls.push([method, params.pane_id]);
      const said = answer(method, params);
      if (said !== null) socket.write(`${JSON.stringify({ id, ...(said as object) })}\n`);
    });
    socket.on("error", () => {});
  }).listen(path);
  undo.push(() => (server.close(), rmSync(dir, { recursive: true, force: true })));
  return { path, calls };
}
const pane = (over: Record<string, unknown> = {}) => (method: string) =>
  method === "pane.get" ? { result: { type: "pane_info", pane: { pane_id: "w1:p1", focused: false, agent_status: "idle", ...over } } } : method === "pane.process_info" ? { result: { process_info: { shell_pid: 200, foreground_processes: [{ pid: 201 }, { pid: 202 }] } } } : { result: { type: "ok" } };

describe("a Herdr pane", () => {
  test("its focus, its agent's state and its processes, on the socket its session named", async () => {
    const at = herdr(pane({ focused: true, agent_status: "working" }));
    const client = createInboxHerdr({ defaultSocket: null });
    expect(await client.paneNow({ kind: "herdr", pane: "w1:p1", socket: at.path })).toEqual({ inFront: true, status: "working", pids: [200, 201, 202], root: 200 });
    expect(at.calls).toEqual([["pane.get", "w1:p1"], ["pane.process_info", "w1:p1"]]);
    // "done" is idle that nobody looked at yet; "unknown" is no word at all.
    expect(await createInboxHerdr({ defaultSocket: herdr(pane({ agent_status: "done" })).path }).paneNow({ kind: "herdr", pane: "w1:p1" })).toMatchObject({ status: "idle" });
    expect(await createInboxHerdr({ defaultSocket: herdr(pane({ agent_status: "unknown" })).path }).paneNow({ kind: "herdr", pane: "w1:p1" })).toMatchObject({ status: null });
  });

  test("a pane Herdr does not have is gone; a Herdr that does not answer, is not there, or is another user's says nothing and is never written to", async () => {
    const none = herdr(() => ({ error: { code: "pane_not_found", message: "no such pane" } }));
    expect(await createInboxHerdr({ defaultSocket: none.path }).paneNow({ kind: "herdr", pane: "w1:p9" })).toBe("gone");
    const quiet = herdr(() => null);
    expect(await createInboxHerdr({ defaultSocket: quiet.path, timeoutMs: 60 }).paneNow({ kind: "herdr", pane: "w1:p1" })).toBeNull();
    expect(await createInboxHerdr({ defaultSocket: join(tmpdir(), "no-herdr.sock") }).closePane({ kind: "herdr", pane: "w1:p1" })).toBe("no_answer");
    const theirs = herdr(pane());
    expect(await createInboxHerdr({ defaultSocket: theirs.path, uid: 12345 }).closePane({ kind: "herdr", pane: "w1:p1" })).toBe("no_answer");
    expect(theirs.calls).toEqual([]);
  });
});
