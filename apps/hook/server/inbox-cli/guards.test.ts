/**
 * The server's own limits on what the commands reach, on a real Inbox (sandboxed: CI or the offload machine runs it),
 * since any program on this computer can call the routes. What can regress: an agent attaching a file its message does
 * not name, or one outside the thread's project (an absolute path, `..`, a link out, a dotfile); a bare call counted as
 * the person's; pairing a cloud agent while cloud agents are off; an agent unable to make an initiative by command.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { startInboxServer, type InboxServer } from "../../../../packages/server/inbox";
import { localRouteFetch } from "../inbox-route-fetch";
import { runInboxCommand } from "./run";

const noTailscale: TailscaleRunner = () => ({ status: 1, stdout: "", stderr: "tailscale: not here" });
const ME = { host: "codex", session: "ses-cli", name: "Codex" };

describe("the routes' own limits for agents", () => {
  const dirs: string[] = [];
  const servers: InboxServer[] = [];
  const was = { sandbox: process.env.PLANNOTATOR_TEST_SANDBOX, home: process.env.HOME };
  let root = "";
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-cli-guards-")));
    dirs.push(root);
    process.env.PLANNOTATOR_TEST_SANDBOX = root;
    process.env.HOME = join(root, "home");
    mkdirSync(process.env.HOME, { recursive: true });
  });
  afterAll(() => {
    for (const server of servers) server.stop();
    for (const [name, value] of [["PLANNOTATOR_TEST_SANDBOX", was.sandbox], ["HOME", was.home]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  const start = async (name: string, config: Record<string, unknown>, cloudAgents = true, board = false) => {
    const dataDir = join(root, name);
    mkdirSync(dataDir, { recursive: true });
    await Bun.write(join(dataDir, "config.json"), JSON.stringify(config));
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, tailscale: noTailscale, cloudAgents, board });
    servers.push(server);
    return server;
  };

  test("attach by an agent or a bare call: only a file the message names, inside the project; the window's press as before", async () => {
    const server = await start("attach", {});
    const project = join(root, "api");
    const outside = join(root, "outside");
    mkdirSync(join(project, "docs"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    for (const [path, text] of [[join(project, "docs", "plan.md"), "# Plan"], [join(project, "notes.md"), "# Notes"], [join(project, ".hidden.md"), "# Hidden"], [join(outside, "creds.md"), "# Creds"]] as const) writeFileSync(path, text);
    symlinkSync(join(outside, "creds.md"), join(project, "link.md"));
    const p = server.store.ensureProject({ name: "api", root: project });
    const sent = server.store.sendMessage({ project_id: p.id, author: { kind: "agent", ...ME }, subject: "Plan", body: `See docs/plan.md, .hidden.md, link.md, ../outside/creds.md and ${join(outside, "creds.md")}.` });
    const message = sent.message.id;
    const thread = sent.message.thread_id;
    const viaCommand = localRouteFetch(server.port, 30_000);
    const attach = async (path: string, extra: Record<string, unknown>) => (await viaCommand("/api/inbox/open-in/file/attach", { method: "POST", body: JSON.stringify({ thread, message, path, ...extra }) })).status;
    for (const extra of [{ by: ME }, {}]) {
      for (const path of ["notes.md", ".hidden.md", "link.md", "../outside/creds.md", join(outside, "creds.md")]) expect([path, (await attach(path, extra)) >= 400]).toEqual([path, true]);
    }
    // Nothing of those was copied in: the message carries no attachment yet.
    expect(server.store.message(message)?.attachments ?? []).toEqual([]);
    expect(await attach("docs/plan.md", { by: ME })).toBe(200);
    // The person's own press in the window reaches a file of the thread the message does not name, as before.
    const pressed = await fetch(`http://127.0.0.1:${server.port}/api/inbox/open-in/file/attach`, { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${server.port}` }, body: JSON.stringify({ serverSession: server.serverSession, thread, message, path: "notes.md" }) });
    expect(pressed.status).toBe(200);
  }, 30_000);

  test("a bare call is an agent's; an initiative by command is that agent's; pairing works with cloud agents off", async () => {
    const server = await start("board", {}, false, true);
    const base = `http://127.0.0.1:${server.port}`;
    const bare = (await (await fetch(`${base}/api/inbox/initiatives`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Bare" }) })).json()) as { initiative: { created_by: { kind: string } } };
    expect(bare.initiative.created_by.kind).toBe("agent");
    const pressed = (await (await fetch(`${base}/api/inbox/initiatives`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ name: "Pressed", serverSession: server.serverSession }) })).json()) as { initiative: { created_by: { kind: string } } };
    expect(pressed.initiative.created_by.kind).toBe("person");
    const out: string[] = [];
    const err: string[] = [];
    const code = await runInboxCommand("initiatives", ["create", "Payments"], { json: true, self: "plannotator", route: async () => localRouteFetch(server.port, 30_000), caller: () => ({ ok: true, by: ME }), out: (t) => void out.push(t), err: (t) => void err.push(t) });
    expect([code, err.join("")]).toEqual([0, ""]);
    expect(JSON.parse(out.join("")).initiative.created_by).toMatchObject({ kind: "agent", host: "codex" });
    const paired = await fetch(`${base}/api/inbox/cloud-agents`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, name: "x", preset: "other" }) });
    // `cloud-agents` is boat and Conductor only: agents a person paired before 0.29.38 keep working with it off.
    expect(paired.status).toBe(200);
  }, 30_000);
});
