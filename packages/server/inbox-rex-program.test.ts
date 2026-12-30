import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxRex } from "./inbox-rex";
import { connectRexProgram, inboxRexProgram } from "./inbox-rex-program";
import { RexCallError, RexUnavailable } from "./inbox-rex-socket";

const dir = mkdtempSync(join(tmpdir(), "plannotator-rex-program-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const SESSION = "session:01a29e54-002c-7264-a59a-2e67842ab115";
const fake = join(dir, "fake-rex.ts");
writeFileSync(fake, `
if (process.env.FAKE_REX_DOWN || !process.argv.includes("--autostart=false")) process.exit(4);
const attached = new Set();
console.log(JSON.stringify({ hello: true }));
for await (const line of console) {
  const { id, method, payload } = JSON.parse(line);
  const say = (more) => console.log(JSON.stringify({ id, ...more }));
  if (method === "vanish") process.exit(1);
  if (method === "slow") setTimeout(() => say({ payload: { was: "slow" } }), 200);
  else if (method === "session.list") say({ payload: { sessions: {} } });
  else if (method === "client.list") say({ payload: { clients: {} } });
  else if (method === "session.create") say({ payload: { session_id: ${JSON.stringify(SESSION)}, initial_windows: [{ window_id: "window:1", block_ids: ["block:" + JSON.stringify(payload.initial_windows[0].layout.block.options.command)] }] } });
  else if (method === "target.resolve") say({ payload: { results: payload.queries.map((query) => ({ status: "resolved", target: { session_id: query, label: "Project" } })) } });
  else if (method === "session.attach") { attached.add(payload.session_id); say({ payload: {} }); }
  else if (method === "session.new_window") say(attached.has(payload.session_id) ? { payload: { window_id: "window:2", block_ids: ["block:2"] } } : { error: "not attached (status=409 code=conflict)" });
  else say({ error: "netapi: no handler (status=404 code=method_not_found)" });
}
`);
const rex = [process.execPath, fake];

test("answers reach the call that asked, an empty list is a list, and Rex's own no is an error with its code", async () => {
  const on = await connectRexProgram(rex, { timeoutMs: 10_000 });
  const slow = on.call("slow");
  expect(await on.call("session.list")).toEqual({ sessions: [] });
  expect(await slow).toEqual({ was: "slow" });
  const no = await on.call("nothing.here").catch((error: unknown) => error);
  expect(no).toBeInstanceOf(RexCallError);
  expect((no as RexCallError).code).toBe("method_not_found");
  const lost = await on.call("vanish").catch((error: unknown) => error);
  expect(lost).toBeInstanceOf(RexUnavailable);
  expect(await on.call("session.list").catch((error: unknown) => error)).toBeInstanceOf(RexUnavailable);
}, 30_000);

test("no server running: unavailable, and none is started", async () => {
  expect(await connectRexProgram(rex, { timeoutMs: 10_000, env: { ...process.env, FAKE_REX_DOWN: "1" } }).catch((error: unknown) => error)).toBeInstanceOf(RexUnavailable);
}, 30_000);

test("a start makes the project's session, then a tab in that same session, with a PowerShell line", async () => {
  const on = createInboxRex({ socketPath: null, headless: true, program: () => rex });
  const first = await on.open({ project: "Project", projectKey: "p", tab: "Claude Code", command: "Set-Location x" });
  expect(first).toMatchObject({ opened: true, session: SESSION });
  expect(first.opened && first.block).toContain('"-Command","Set-Location x"');
  expect(await on.open({ project: "Project", projectKey: "p", tab: "Pi", command: "pi" })).toMatchObject({ opened: true, session: SESSION, window: "window:2", block: "block:2" });
  on.close();
}, 30_000);

test("Rex is looked for only while a Rex server's pipe is there", () => {
  const which = () => null;
  const installed = (path: string) => path.endsWith("rex.exe");
  expect(inboxRexProgram(() => "C:\\rex\\rex.exe", {}, () => ["docker"], installed)).toBeNull();
  expect(inboxRexProgram(() => "C:\\rex\\rex.exe", {}, () => ["rex-S-1-5"], installed)).toBe("C:\\rex\\rex.exe");
  expect(inboxRexProgram(which, { ProgramFiles: "D:\\Apps" }, () => ["rex-S-1-5"], installed)).toContain("Rex Server");
});
