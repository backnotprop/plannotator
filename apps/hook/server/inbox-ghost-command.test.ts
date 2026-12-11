/**
 * `plannotator inbox ghost` (inbox-ghost-command.ts). The failures these guard: a call without `--thread` or without
 * its words reaching the Inbox, the words or `--to` lost on the way, the caller's session not sent, an Inbox's refusal
 * printed as a success, and an Inbox from before the route read as a refusal of the words.
 */
import { expect, test } from "bun:test";
import { GHOST_WORDS } from "@plannotator/shared/inbox/ghost-thread";
import { INBOX_COMMAND_USAGE } from "./cli";
import { parseGhostCommand, runInboxGhostCommand } from "./inbox-ghost-command";

function run(argv: string[], answer: { status: number; json: unknown }, env: Record<string, string> = {}) {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = runInboxGhostCommand(argv, {
    env,
    ensureRunning: () => Promise.reject(new Error("no Inbox in a test")),
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
    fetchRoute: async (path, init) => {
      sent.push({ path, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return Response.json(answer.json, { status: answer.status });
    },
  });
  return code.then((exit) => ({ exit, sent, out: out.join(""), err: err.join("") }));
}

test("--thread and the words are required; nothing is sent without them", async () => {
  expect(parseGhostCommand(["hi"])).toEqual({ ok: false, error: "inbox ghost takes --thread <id>." });
  expect(parseGhostCommand(["--thread", "msg_1"])).toEqual({ ok: false, error: "inbox ghost takes its words, in quotes." });
  const bad = await run(["hi"], { status: 200, json: {} });
  expect(bad.exit).toBe(2);
  expect(bad.sent).toEqual([]);
  expect(bad.err).toContain(GHOST_WORDS.usage);
});

test("the words, --to and the caller's session go to the agents' route; its answer is printed", async () => {
  const said = await run(["--thread", "msg_1", "--to", "Codex", "--session", "ses_claude", "Ready?"], { status: 200, json: { text: GHOST_WORDS.said("Codex"), thread_id: "msg_1" } });
  expect(said.exit).toBe(0);
  expect(said.sent[0]!.path).toBe("/api/inbox/ghost");
  expect(said.sent[0]!.body).toMatchObject({ thread: "msg_1", text: "Ready?", to: "Codex", by: { session: "ses_claude" } });
  expect(said.out).toBe(`${GHOST_WORDS.said("Codex")}\n`);
});

/** The words of a shell command line, as a shell splits them: a double-quoted word is one word, its escapes undone. */
const shellWords = (line: string): string[] => [...line.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]!));

test("every command an agent is shown runs when copied, with a name that has a space", () => {
  const lines = [GHOST_WORDS.wake("Claude Code 2", "msg_1"), GHOST_WORDS.wakePerson("msg_1"), GHOST_WORDS.hint("msg_1"),GHOST_WORDS.sendRefused("msg_1")];
  for (const line of lines) {
    const command = /plannotator inbox ghost (.*?"<text>")/.exec(line)![1]!;
    const parsed = parseGhostCommand(shellWords(command));
    expect([line, parsed.ok]).toEqual([line, true]);
  }
  const wake = parseGhostCommand(shellWords(/plannotator inbox ghost (.*?"<text>")/.exec(GHOST_WORDS.wake("Claude Code 2", "msg_1"))![1]!));
  expect(wake.ok && wake.call.to).toBe("Claude Code 2");
});

test("a name with a newline keeps a printed command on one line", () => {
  const line = GHOST_WORDS.wake("Codex", "msg_1", "Claude\nCode\t2");
  expect(line).not.toMatch(/[\n\r\t]/);
  const parsed = parseGhostCommand(shellWords(/plannotator inbox ghost (.*?"<text>")/.exec(line)![1]!));
  expect(parsed.ok && parsed.call.to).toBe("Claude Code 2");
});

test("a shell that names no session sends its host, so the Inbox can take its one agent, and prints a refusal", async () => {
  const words = GHOST_WORDS.nameYourself("OpenCode");
  const asked = await run(["--thread", "msg_1", "Hi"], { status: 422, json: { code: "session_unknown", error: words } }, { OPENCODE: "1" });
  expect(asked.sent[0]!.body.by).toEqual({ name: "OpenCode", host: "opencode" });
  expect(asked).toMatchObject({ exit: 1, out: "", err: `session_unknown: ${words}\n` });
  expect((await run(["--thread", "msg_1", "Hi"], { status: 422, json: {} })).sent[0]!.body.by).toEqual({});
});

test("inbox --help lists ghost, and every one-word entry's description starts in the same column", () => {
  expect(INBOX_COMMAND_USAGE).toContain("  plannotator inbox ghost ");
  const columns = INBOX_COMMAND_USAGE.split("\n").flatMap((line) => /^  plannotator inbox \S+ {2,}(?=\S)/.exec(line)?.[0].length ?? []);
  expect(columns.length).toBeGreaterThan(5);
  expect(new Set(columns)).toEqual(new Set([34]));
});

test("a refusal exits 1 with its code; an Inbox without the route is told to update", async () => {
  const refused = await run(["--thread", "msg_1", "--session", "ses_x", "Hi"], { status: 409, json: { code: "not_in_thread", error: GHOST_WORDS.notInThread("msg_1") } });
  expect(refused).toMatchObject({ exit: 1, out: "", err: `not_in_thread: ${GHOST_WORDS.notInThread("msg_1")}\n` });
  const old = await run(["--thread", "msg_1", "--session", "ses_x", "Hi"], { status: 404, json: { error: "Not found" } });
  expect(old.err).toStartWith("inbox_needs_update:");
});
