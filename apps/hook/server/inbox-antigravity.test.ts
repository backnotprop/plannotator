/**
 * `plannotator inbox antigravity` (inbox-antigravity-command.ts): the hand-over
 * an Antigravity CLI conversation's agent writes, and the stdio shim filing an
 * Antigravity call as its conversation (inbox-mcp-shim.ts). A scratch data
 * folder; nothing is run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  INBOX_ANTIGRAVITY_APP_TEXT,
  INBOX_ANTIGRAVITY_LINKED_TEXT,
  INBOX_ANTIGRAVITY_OUTSIDE_TEXT,
  INBOX_ANTIGRAVITY_PRINT_TEXT,
  agyArgsPrint,
  agyPrintRunAbove,
  AGY_PS_CALL_TIMEOUT_MS,
  AGY_PS_WALK_MS,
  runInboxAntigravityCommand,
  walkAgyAncestors,
  type AgyAncestor,
} from "./inbox-antigravity-command";
import { antigravityPrintRun } from "@plannotator/core/inbox-types";
import { readAntigravityLinkFile } from "../../../packages/server/inbox-antigravity-link-file";
import { fillInboxToolArguments, markAgyPrintRun } from "./inbox-mcp-shim";
import { notifyInboxOfAntigravityLink } from "./inbox-antigravity-notify";

const CONVERSATION = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const TOKEN = "7b46aaaa-bbbb-cccc-dddd-eeeeffff0000";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A pid no process has (above the largest pid macOS and Linux hand out). */
const GONE_PID = 2 ** 22 + 12345;
const AGY: AgyAncestor[] = [
  { pid: GONE_PID + 1, args: ["zsh", "-c", "plannotator inbox antigravity"] },
  { pid: process.pid, args: ["/home/x/.local/bin/agy", "--dangerously-skip-permissions"] },
];

function run(
  env: Record<string, string>,
  ancestors: AgyAncestor[] = AGY,
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-agy-link-")),
  more: { cwd?: string; notify?: (conversation: string) => Promise<unknown> } = {},
) {
  roots.push(dataDir);
  const out: string[] = [];
  const err: string[] = [];
  const linkPath = join(dataDir, "inbox", "antigravity", "links", `${CONVERSATION}.json`);
  const code = runInboxAntigravityCommand([], { env, dataDir, write: (line) => out.push(line), writeError: (line) => err.push(line), ancestors: () => ancestors, notify: async () => {}, ...more });
  return { code, out, err, linkPath, dataDir };
}

const cliEnv = {
  ANTIGRAVITY_AGENT: "1",
  ANTIGRAVITY_CONVERSATION_ID: CONVERSATION,
  ANTIGRAVITY_LS_ADDRESS: "localhost:56548",
  ANTIGRAVITY_CSRF_TOKEN: TOKEN,
  ANTIGRAVITY_APP_DATA_DIR: "/home/x/.gemini/antigravity-cli",
};

describe("plannotator inbox antigravity", () => {
  test("a CLI conversation: the hand-over is written 0600 in a 0700 folder, and the token is never printed", async () => {
    const r = run(cliEnv);
    expect(await r.code).toBe(0);
    expect(r.out).toEqual([INBOX_ANTIGRAVITY_LINKED_TEXT]);
    expect([...r.out, ...r.err].join("\n")).not.toContain(TOKEN);
    expect(statSync(r.linkPath).mode & 0o777).toBe(0o600);
    expect(statSync(join(r.dataDir, "inbox", "antigravity", "links")).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(r.linkPath, "utf8"))).toMatchObject({ conversation: CONVERSATION, address: "localhost:56548", token: TOKEN, pid: process.pid });
    // The Inbox's checked reader (the one every lookup and send goes through) takes what the command wrote.
    expect(readAntigravityLinkFile(join(r.dataDir, "inbox", "antigravity", "links"), `${CONVERSATION}.json`)).toMatchObject({ token: TOKEN, handover: { conversation: CONVERSATION, pid: process.pid } });
  });

  test("the hand-over names its folder and its Rex pane, then the running Inbox is told the conversation (never the token)", async () => {
    const told: { conversation: string; written: boolean }[] = [];
    const rex = { TERM_PROGRAM: "rex", REX_SESSION: "session:11111111-2222-4333-8444-555555555555", REX_BLOCK: "block:66666666-7777-4888-9999-000000000000" };
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agy-link-"));
    const linkPath = join(dataDir, "inbox", "antigravity", "links", `${CONVERSATION}.json`);
    const r = run({ ...cliEnv, ...rex }, AGY, dataDir, {
      cwd: "/work/ledger",
      notify: async (conversation) => void told.push({ conversation, written: existsSync(linkPath) }),
    });
    expect(await r.code).toBe(0);
    expect(JSON.parse(readFileSync(r.linkPath, "utf8"))).toMatchObject({ cwd: "/work/ledger", place: { kind: "rex", session: rex.REX_SESSION, block: rex.REX_BLOCK } });
    expect(told).toEqual([{ conversation: CONVERSATION, written: true }]);
    expect(r.out).toEqual([INBOX_ANTIGRAVITY_LINKED_TEXT]);

    // In a terminal inside the Rex pane that sets its own TERM_PROGRAM: that terminal, never the pane.
    const plain = run({ ...cliEnv, ...rex, TERM_PROGRAM: "tmux" }, AGY, undefined, { cwd: "/work/ledger" });
    expect(await plain.code).toBe(0);
    expect(JSON.parse(readFileSync(plain.linkPath, "utf8")).place).toEqual({ kind: "terminal", app: "tmux" });
  });

  test("an Inbox that cannot be told changes nothing for the agent: the same words, exit 0", async () => {
    const r = run(cliEnv, AGY, undefined, { notify: () => Promise.reject(new Error("connection refused")) });
    expect(await r.code).toBe(0);
    expect(r.out).toEqual([INBOX_ANTIGRAVITY_LINKED_TEXT]);
    expect(r.err).toEqual([]);
    expect(existsSync(r.linkPath)).toBe(true);
  });

  test("telling the Inbox: the control route with the Inbox token, the conversation only; no Inbox or a failure answers false", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    expect(await notifyInboxOfAntigravityLink("/nowhere", CONVERSATION, { running: async () => ({ port: 41234, token: "inbox-token" }), fetch: fetchStub })).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("http://127.0.0.1:41234/api/inbox/control/antigravity-link");
    expect(sent[0]!.init.method).toBe("POST");
    expect((sent[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer inbox-token");
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({ conversation: CONVERSATION });

    expect(await notifyInboxOfAntigravityLink("/nowhere", CONVERSATION, { running: async () => null, fetch: fetchStub })).toBe(false);
    expect(sent).toHaveLength(1);
    const failing = (async () => {
      throw new Error("refused");
    }) as unknown as typeof fetch;
    expect(await notifyInboxOfAntigravityLink("/nowhere", CONVERSATION, { running: async () => ({ port: 41234, token: "inbox-token" }), fetch: failing })).toBe(false);
  });

  test("writing a hand-over removes the ones whose agy is gone, and keeps a running one's", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-agy-link-"));
    const dir = join(dataDir, "inbox", "antigravity", "links");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ended = "11111111-2222-4333-8444-555555555555";
    const running = "66666666-7777-4888-9999-aaaaaaaaaaaa";
    const old = (conversation: string, pid: number) =>
      writeFileSync(join(dir, `${conversation}.json`), JSON.stringify({ conversation, address: "localhost:50001", token: "old-token-0123456789", at: "2026-01-01T00:00:00.000Z", pid }), { mode: 0o600 });
    old(ended, GONE_PID);
    old(running, process.pid);
    const r = run(cliEnv, AGY, dataDir);
    expect(await r.code).toBe(0);
    expect(existsSync(join(dir, `${ended}.json`))).toBe(false);
    expect(existsSync(join(dir, `${running}.json`))).toBe(true);
    expect(existsSync(r.linkPath)).toBe(true);
  });

  test("the App or the IDE: nothing to write, the Inbox reads their own file", async () => {
    const r = run({ ...cliEnv, ANTIGRAVITY_APP_DATA_DIR: "/home/x/.gemini/antigravity" });
    expect(await r.code).toBe(0);
    expect(r.out).toEqual([INBOX_ANTIGRAVITY_APP_TEXT]);
    expect(existsSync(r.linkPath)).toBe(false);
  });

  test("agy -p ends after its turn: refused, nothing written", async () => {
    const r = run(cliEnv, [
      { pid: GONE_PID, args: ["zsh", "-c", "x"] },
      { pid: process.pid, args: ["agy", "--dangerously-skip-permissions", "-p", "do", "it"] },
    ]);
    expect(await r.code).toBe(1);
    expect(r.out).toEqual([INBOX_ANTIGRAVITY_PRINT_TEXT]);
    expect(existsSync(r.linkPath)).toBe(false);
  });

  test("outside a conversation's command (no agent API in the environment): refused", async () => {
    const r = run({ ANTIGRAVITY_CONVERSATION_ID: CONVERSATION });
    expect(await r.code).toBe(1);
    expect(r.err).toEqual([INBOX_ANTIGRAVITY_OUTSIDE_TEXT]);
    const remote = run({ ...cliEnv, ANTIGRAVITY_LS_ADDRESS: "example.com:56548" });
    expect(await remote.code).toBe(1);
    expect(existsSync(remote.linkPath)).toBe(false);
  });

  test("print mode is read from agy's own arguments only", () => {
    expect(agyArgsPrint(["agy", "-p", "x"])).toBe(true);
    expect(agyArgsPrint(["/u/.local/bin/agy", "--print=x"])).toBe(true);
    expect(agyArgsPrint(["agy", "--prompt", "x"])).toBe(true);
    expect(agyArgsPrint(["agy", "--prompt-interactive", "x"])).toBe(false);
    expect(agyArgsPrint(["agy", "-i", "x"])).toBe(false);
    expect(agyArgsPrint(["agy", "--", "-p"])).toBe(false);
    expect(agyArgsPrint(["zsh", "-c", "agy -p x"])).toBe(false);
  });
});

test("the shim files an Antigravity call as its conversation", () => {
  const meta = {
    "antigravity.google/artifacts_dir": `/home/x/.gemini/antigravity-cli/brain/${CONVERSATION}`,
    "antigravity.google/conversation_id": CONVERSATION,
    "antigravity.google/root_conversation_id": CONVERSATION,
  };
  const call = (m: unknown) =>
    fillInboxToolArguments({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "hi" }, _meta: m as Record<string, unknown> } }, "/work", "ses_OWN", null).params!
      .arguments as Record<string, unknown>;
  expect(call(meta)).toMatchObject({ agent_host: "antigravity", agent_session: CONVERSATION, agent_name: "Antigravity" });
  // A subagent's call is not its root conversation's: the shim's own session.
  expect(call({ ...meta, "antigravity.google/root_conversation_id": "6640fa39-c263-49df-b314-312ed85b242f" })).toMatchObject({ agent_session: "ses_OWN" });
});

test("the shim marks a CLI call from an agy print run, asking about the processes only for such a call", () => {
  const cli = {
    "antigravity.google/artifacts_dir": `/home/x/.gemini/antigravity-cli/brain/${CONVERSATION}`,
    "antigravity.google/conversation_id": CONVERSATION,
    "antigravity.google/root_conversation_id": CONVERSATION,
  };
  const app = { ...cli, "antigravity.google/artifacts_dir": `/home/x/.gemini/antigravity/brain/${CONVERSATION}` };
  let asked = 0;
  const marked = (meta: unknown, print: boolean) =>
    antigravityPrintRun(
      markAgyPrintRun({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_thread", arguments: {}, _meta: meta as Record<string, unknown> } }, () => (asked++, print)).params!._meta,
    );
  expect(marked(cli, true)).toBe(true);
  expect(marked(cli, false)).toBe(false);
  expect(asked).toBe(2);
  expect(marked(app, true)).toBe(false);
  expect(marked({}, true)).toBe(false);
  expect(asked).toBe(2);
});

describe("the shim's print-run look at the processes above it (a stand-in ps; the real one is never run)", () => {
  /** Each pid's `ps -o ppid=,command=` line, or null for a call that failed or ran out of time; every call noted. */
  const fakePs = (table: Record<number, string | null>, clock?: { at: number; perCall: number }) => {
    const calls: { pid: number; timeoutMs: number }[] = [];
    const read = (pid: number, timeoutMs: number) => {
      calls.push({ pid, timeoutMs });
      if (clock) clock.at += clock.perCall;
      return table[pid] ?? null;
    };
    return { calls, read, now: clock ? () => clock.at : undefined };
  };
  const onPosix = process.platform !== "win32";

  test("agy -p above: a print run, and the walk stops there; an interactive agy: not one", () => {
    const print = fakePs({ 500: "400 plannotator inbox mcp", 400: "300 /u/.local/bin/agy -p fix it", 300: "1 zsh" });
    expect(agyPrintRunAbove(500, print)).toBe(onPosix);
    if (onPosix) expect(print.calls.map((c) => c.pid)).toEqual([500, 400]);
    const normal = fakePs({ 500: "400 plannotator inbox mcp", 400: "1 /u/.local/bin/agy --dangerously-skip-permissions" });
    expect(agyPrintRunAbove(500, normal)).toBe(false);
  });

  test("each ps call is bounded, and any failure before agy -p answers 'not a print run'", () => {
    const failing = fakePs({ 500: "400 plannotator inbox mcp", 400: null, 300: "1 /u/.local/bin/agy -p fix it" });
    expect(agyPrintRunAbove(500, failing)).toBe(false);
    for (const call of failing.calls) expect(call.timeoutMs).toBeLessThanOrEqual(AGY_PS_CALL_TIMEOUT_MS);
    expect(agyPrintRunAbove(500, fakePs({}))).toBe(false);
  });

  test("the whole walk has a cap: ps calls that each use their whole time stop it, and the answer is 'not a print run'", () => {
    // A long chain with agy -p far up; each call takes its full time.
    const table: Record<number, string> = {};
    for (let pid = 100; pid > 90; pid--) table[pid] = `${pid - 1} sh`;
    table[90] = "1 /u/.local/bin/agy -p fix it";
    const slow = fakePs(table, { at: 0, perCall: AGY_PS_CALL_TIMEOUT_MS });
    expect(agyPrintRunAbove(100, slow)).toBe(false);
    if (!onPosix) return;
    expect(slow.calls.length).toBe(Math.ceil(AGY_PS_WALK_MS / AGY_PS_CALL_TIMEOUT_MS));
    // The last call is given only what is left of the walk's time.
    expect(slow.calls.at(-1)!.timeoutMs).toBe(AGY_PS_WALK_MS - (slow.calls.length - 1) * AGY_PS_CALL_TIMEOUT_MS);
  });

  test("at most 12 levels are read", () => {
    const table: Record<number, string> = {};
    for (let pid = 100; pid > 70; pid--) table[pid] = `${pid - 1} sh`;
    const deep = fakePs(table);
    expect(agyPrintRunAbove(100, deep)).toBe(false);
    if (onPosix) expect(deep.calls.length).toBe(12);
    expect(walkAgyAncestors(100, { read: deep.read }).ancestors).toHaveLength(12);
  });
});
