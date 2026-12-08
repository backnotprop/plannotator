import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { createInboxWorld, destroyInboxWorld, registry, removeStubbedHtml, stubBuiltHtml, worldEnv, type InboxWorld } from "../../../tests/helpers/inbox-world";
import { startRelay, until, type Json, type Relay } from "./wrangler-relay";

/**
 * Two stand-in Claude Code cloud sessions share one environment pairing string and reach the Inbox through the relay
 * under wrangler dev. A stand-in `claude` first on the Inbox's PATH records each wake, so the person's own never runs.
 */
describe("one environment pairing for many cloud sessions, through the relay under wrangler dev", () => {
  let relay: Relay;
  let w: InboxWorld;
  let stubs: string[] = [];
  let env: Record<string, string> = {};
  let base = "";
  let serverSession = "";
  let pairingString = "";
  let parent = "";
  let sessionsRoot = "";
  let wakeLog = "";

  const win = async (path: string, body?: Json) => {
    const answer = await fetch(`${base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Origin: base },
      ...(body ? { body: JSON.stringify({ serverSession, ...body }) } : {}),
    });
    return { status: answer.status, json: (await answer.json()) as Json };
  };

  /** Makes a git repository with an origin and a branch, as a cloud session's checkout. */
  const checkout = (name: string, remote: string, branch: string) => {
    const dir = join(sessionsRoot, name);
    mkdirSync(dir, { recursive: true });
    for (const args of [["init", "-q", "-b", branch], ["remote", "add", "origin", remote]]) Bun.spawnSync(["git", ...args], { cwd: dir });
    return dir;
  };

  const session = (id: string, cwd: string) => (action: string, args?: Json, extra: Record<string, string> = {}) => {
    const run = Bun.spawnSync([join(w.bin, "plannotator"), "inbox", "call", action, ...(args ? [JSON.stringify(args)] : [])], {
      cwd,
      env: {
        PATH: w.path,
        HOME: join(sessionsRoot, "home"),
        PLANNOTATOR_DATA_DIR: join(sessionsRoot, "home", ".plannotator"),
        PLANNOTATOR_BROWSER: NO_BROWSER,
        TMPDIR: tmpdir(),
        PLANNOTATOR_PAIRING: pairingString,
        CLAUDE_CODE_REMOTE: "true",
        ...(id ? { CLAUDE_CODE_REMOTE_SESSION_ID: id } : {}),
        ...extra,
      },
    });
    return { code: run.exitCode, stdout: run.stdout.toString(), stderr: run.stderr.toString() };
  };

  const children = async () => ((await win("/api/inbox/cloud-agents")).json.agents as Json[]).filter((agent) => agent.parent === parent);

  beforeAll(async () => {
    relay = await startRelay("cloud-environment", {});
    stubs = stubBuiltHtml();
    w = createInboxWorld("plannotator-relay-environment-", "cloud-environment", "cloud-environment", { phones: false });
    sessionsRoot = join(w.root, "sessions");
    mkdirSync(join(sessionsRoot, "home"), { recursive: true });
    wakeLog = join(w.root, "claude-wakes.jsonl");
    const stand = join(w.bin, "claude");
    writeFileSync(
      stand,
      `#!/bin/sh\ntext=$(cat)\nprintf '%s\\n' "$(printf '{"args":"%s"}' "$*")" >> '${wakeLog}'\nprintf '%s' "$text" > '${wakeLog}.'"$3"\necho '{"ok":true,"session_id":"'"$3"'","url":"https://claude.ai/code/session_01Stand"}'\n`,
    );
    chmodSync(stand, 0o755);
    env = { ...(process.env as Record<string, string>), ...worldEnv(w), PLANNOTATOR_RELAY_URL: relay.url };
    const run = Bun.spawnSync([join(w.bin, "plannotator"), "inbox", "--background"], { env, cwd: w.root });
    if (run.exitCode !== 0) throw new Error(`inbox --background failed: ${run.stderr.toString()}`);
    expect(realpathSync(w.root).startsWith(realpathSync(tmpdir()))).toBe(true);
    base = `http://127.0.0.1:${registry(w).port}`;
    serverSession = ((await (await fetch(`${base}/api/inbox/health`)).json()) as Json).serverSession;
    const paired = await win("/api/inbox/cloud-agents", { preset: "claude-environment" });
    expect(paired.status).toBe(200);
    pairingString = paired.json.pairing;
    parent = paired.json.agent.session;
    expect(paired.json.setup.kind).toBe("claude-environment");
    expect(paired.json.setup.variable).toBe(`PLANNOTATOR_PAIRING=${pairingString}`);
  }, 120_000);

  afterAll(async () => {
    if (w) await destroyInboxWorld(w);
    removeStubbedHtml(stubs);
    await relay?.stop();
  });

  test("two sessions with the same string are two agents, named by repository and branch; the same session again is the same agent", async () => {
    const api = session("cse_01ApiSession01", checkout("api", "git@github.com:acme/api.git", "fix-login"));
    const web = session("cse_01WebSession02", checkout("web", "https://github.com/acme/web.git", "docs"));
    expect(await children()).toEqual([]);

    const first = api("whoami");
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ name: "acme/api · fix-login", paired_as: "Claude Code cloud" });
    expect(JSON.parse(web("whoami").stdout)).toMatchObject({ name: "acme/web · docs" });
    expect(api("whoami").code).toBe(0);
    expect((await children()).map((agent) => agent.name).sort()).toEqual(["acme/api · fix-login", "acme/web · docs"]);
  }, 60_000);

  test("each posts as itself, and the person's reply wakes only its session through claude --cloud", async () => {
    const api = session("cse_01ApiSession01", join(sessionsRoot, "api"));
    const web = session("cse_01WebSession02", join(sessionsRoot, "web"));
    const sent = JSON.parse(api("send_message", { subject: "Login fix", body: "The login fix is pushed. Merge it?" }).stdout) as Json;
    expect(web("send_message", { subject: "Docs", body: "Docs are rewritten." }).code).toBe(0);
    const thread = (await win(`/api/inbox/threads/${sent.thread_id}`)).json.thread as Json;
    const [apiAgent] = (await children()).filter((agent) => agent.name === "acme/api · fix-login");
    expect(thread.messages[0].author).toMatchObject({ kind: "agent", host: "cloud-claude-session", session: apiAgent!.session });

    await win(`/api/inbox/messages/${sent.message_id}/reply`, { words: "Yes, merge it.", idempotency_key: "r1" });
    const wakes = await until(() => (readFileSync(wakeLog, { encoding: "utf8", flag: "a+" }).trim().split("\n").filter(Boolean)), (lines) => lines.length >= 1, "the wake");
    expect(wakes.map((line) => JSON.parse(line).args)).toEqual(["-p --cloud cse_01ApiSession01 --output-format json"]);
    expect(readFileSync(`${wakeLog}.cse_01ApiSession01`, "utf8")).toContain("Yes, merge it.");
    await until(async () => ((await win(`/api/inbox/threads/${sent.thread_id}`)).json.thread as Json).messages.some((m: Json) => m.cloud_wake?.state === "started"), (done) => done, "the started wake");
  }, 60_000);

  test("a call with the string from outside a cloud session is refused with what to set", () => {
    const outside = session("", join(sessionsRoot, "api"));
    const answer = outside("whoami");
    expect(answer.code).toBe(1);
    expect(answer.stderr).toContain("cloud_session_needed");
    expect(answer.stderr).toContain("CLAUDE_CODE_REMOTE_SESSION_ID");
  }, 30_000);
});
