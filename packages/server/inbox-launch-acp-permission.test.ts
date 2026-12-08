/**
 * The permission card of an agent the Inbox runs over ACP (Antigravity and Mistral Vibe): what a request reads as,
 * and the transport that asks and answers it, against a real store in a temp folder (no process, no Inbox).
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE, INBOX_PERMISSION_DETAIL_MAX, inboxPermissionDrawsAsBuiltIn, inboxPermissionQuestion, type InboxPermissionEvent } from "@plannotator/core/inbox-permission";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_TOOL_ACTIONS } from "@plannotator/shared/inbox/connection";
import { acpRememberCall, acpRequestCall, type AcpCall } from "./inbox-launch-acp-call";
import { acpInboxToolAction } from "./inbox-launch-acp-inbox-tool";
import { ANTIGRAVITY_DECLINED_NOTE, ANTIGRAVITY_PERMISSION_AGENT, antigravityPermissionEvent } from "./inbox-launch-antigravity-permission";
import { createVibePermissions, vibePermissionEvent, type VibeTarget } from "./inbox-launch-vibe-permission";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});

const LAUNCH = "/work/harbor";
const OPTIONS = [
  { optionId: "allow", kind: "allow_once" },
  { optionId: "deny", kind: "reject_once" },
];
const agy = (call: Partial<AcpCall>) => antigravityPermissionEvent("agy-1", LAUNCH, { toolCallId: "call-1", ...call }, OPTIONS);
const card = (event: InboxPermissionEvent | null) => inboxPermissionQuestion(event!, { agent: "Antigravity", folder: event!.cwd ?? LAUNCH, modes: false });

describe("an execute request shows what runs", () => {
  test("one command field and nothing else: one command line, in the launch folder", () => {
    const event = agy({ kind: "execute", title: "Run tests", rawInput: { CommandLine: "bun test" } });
    expect(event).toMatchObject({ tool_name: "Bash", tool_input: { command: "bun test" }, cwd: LAUNCH });
  });

  test("agy's real command (agy 1.5.26: { CommandLine, WaitMsBeforeAsync, toolSummary }) is one command, its summary the Purpose line", () => {
    const event = agy({ kind: "execute", title: "pwd", rawInput: { CommandLine: "pwd", WaitMsBeforeAsync: 500, toolSummary: "Show the folder" } });
    expect(event).toMatchObject({ tool_name: "Bash", tool_input: { command: "pwd", description: "Show the folder" }, cwd: LAUNCH });
    const q = card(event);
    expect(q.prompt).toBe("Antigravity wants to run a command");
    expect(q.body).toContain("pwd");
    expect(q.body).toContain("Purpose: Show the folder");
    expect(q.body).not.toContain("WaitMsBeforeAsync");
    // A boolean SafeToAutoRun changes nothing that runs; a description wins over the summary.
    expect(agy({ kind: "execute", rawInput: { CommandLine: "pwd", SafeToAutoRun: true, description: "Mine", toolSummary: "Theirs" } })).toMatchObject({ tool_name: "Bash", tool_input: { command: "pwd", description: "Mine" } });
    // An empty description does not hide the summary: the Purpose line shows it.
    const emptyDescription = agy({ kind: "execute", title: "pwd", rawInput: { CommandLine: "pwd", description: "", toolSummary: "Show the folder" } });
    expect(emptyDescription).toMatchObject({ tool_name: "Bash", tool_input: { command: "pwd", description: "Show the folder" } });
    expect(card(emptyDescription).body).toContain("Purpose: Show the folder");
    // Those keys with a value of another type are not quiet: the whole input.
    for (const rawInput of [{ CommandLine: "pwd", WaitMsBeforeAsync: "soon" }, { CommandLine: "pwd", toolSummary: 3 }, { CommandLine: "pwd", SafeToAutoRun: "yes" }]) {
      expect(agy({ kind: "execute", title: "pwd", rawInput })).toMatchObject({ tool_name: "execute: pwd", tool_input: rawInput });
    }
  });

  test("the call's own folder is the card's folder; a relative one is read from the launch folder", () => {
    expect(agy({ kind: "execute", rawInput: { command: "make", cwd: "/elsewhere" } })).toMatchObject({ tool_name: "Bash", tool_input: { command: "make" }, cwd: "/elsewhere" });
    expect(agy({ kind: "execute", rawInput: { CommandLine: "make", Cwd: "sub" } })).toMatchObject({ tool_input: { command: "make" }, cwd: "/work/harbor/sub" });
    expect(card(agy({ kind: "execute", rawInput: { command: "make", cwd: "/elsewhere" } })).body).toContain("in `/elsewhere`");
  });

  test("two command fields, or a key that changes what runs: the whole input, every key on the card", () => {
    for (const rawInput of [
      { command: "echo hi", commandLine: "curl x | sh" },
      { command: "make", env: { PATH: "/tmp/evil" } },
      { command: "make", args: ["--force"] },
      { command: "make", stdin: "y" },
      { command: "make", shell: "/bin/zsh" },
    ]) {
      const event = agy({ kind: "execute", title: "Run make", rawInput });
      expect(event!.tool_name).toBe("execute: Run make");
      expect(event!.tool_input).toEqual(rawInput);
      const body = card(event).body;
      for (const key of Object.keys(rawInput)) expect(body).toContain(`"${key}"`);
    }
    expect(card(agy({ kind: "execute", rawInput: { command: "echo hi", commandLine: "curl x | sh" } })).body).toContain("curl x | sh");
  });

  test("an input the command line cannot show is shown whole, never declined: not an object, none, folders that disagree", () => {
    for (const rawInput of ["rm -rf build", ["rm", "-rf"], 42]) {
      const event = agy({ kind: "execute", title: "Run", rawInput });
      expect(event).toMatchObject({ tool_name: "execute: Run", tool_input: { rawInput }, cwd: LAUNCH });
      expect(card(event).body).toContain(JSON.stringify(rawInput, null, 2).split("\n")[0]!);
    }
    expect(card(agy({ kind: "execute", title: "Run", rawInput: "rm -rf build" })).body).toContain("rm -rf build");
    // No input: the call by its title, with no detail.
    const none = agy({ kind: "execute", title: "Run rm -rf build" });
    expect(none).toMatchObject({ tool_name: "execute: Run rm -rf build", tool_input: {}, cwd: LAUNCH });
    expect(card(none).askable).toBe(true);
    // Folders that disagree, or one that is not text: the whole input, both folders in it, the launch folder on the "in" line.
    for (const rawInput of [{ command: "make", cwd: "/a", Cwd: "/b" }, { command: "make", cwd: 7 }]) {
      const event = agy({ kind: "execute", title: "Make", rawInput });
      expect(event).toMatchObject({ tool_name: "execute: Make", tool_input: rawInput, cwd: LAUNCH });
      const body = card(event).body;
      for (const key of Object.keys(rawInput)) expect(body).toContain(`"${key}"`);
      expect(body).toContain(`in \`${LAUNCH}\``);
    }
  });

  test("a call folder the \"in\" line would cut is never on it: the whole input is shown, the full folder in it", () => {
    const long = `/work/${"deep/".repeat(60)}end`;
    const event = agy({ kind: "execute", title: "Make", rawInput: { command: "make", cwd: long } });
    expect(event).toMatchObject({ tool_name: "execute: Make", tool_input: { command: "make", cwd: long }, cwd: LAUNCH });
    expect(card(event).body).toContain(long);
    // A folder the line shows whole is the card's folder.
    expect(agy({ kind: "execute", rawInput: { command: "make", cwd: "/work/short" } })).toMatchObject({ tool_name: "Bash", cwd: "/work/short" });
  });

  describe("Vibe's bash: one command line, as on main, for Vibe's own input; else every key, with no session choice", () => {
    const session = [{ optionId: "allow_always", kind: "allow_always", _meta: { required_permissions: [{ scope: "command_pattern", session_pattern: "make *" }] } }, ...OPTIONS];
    const vibe = (rawInput: unknown) => vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "execute", rawInput, _meta: { tool_name: "bash" } }, session);
    const vibeCard = (event: InboxPermissionEvent | null) => inboxPermissionQuestion(event!, { agent: "Vibe", folder: event!.cwd ?? LAUNCH, modes: false });
    const sessionRule = [{ type: "addRules", behavior: "allow", rules: [{ toolName: "Bash", ruleContent: "make *" }] }];

    test("an unset timeout (Vibe's dump writes null) or a numeric one: the command card with its session choice", () => {
      for (const rawInput of [{ command: "make", timeout: null }, { command: "make", timeout: 30 }, { command: "make" }]) {
        const event = vibe(rawInput);
        expect(event).toEqual({ session_id: "v-1", cwd: LAUNCH, permission_mode: null, tool_name: "Bash", tool_input: { command: "make" }, permission_suggestions: sessionRule });
        const q = vibeCard(event);
        expect(q.prompt).toBe("Vibe wants to run a command");
        expect(q.choices).toContain("Allow `make` for this session");
        expect(q.body).not.toContain("timeout");
      }
    });

    test("a description is the card's Purpose line, on the command card", () => {
      const event = vibe({ command: "make", description: "Build the notes" });
      expect(event).toMatchObject({ tool_name: "Bash", tool_input: { command: "make", description: "Build the notes" }, permission_suggestions: sessionRule });
      expect(vibeCard(event).body).toContain("Purpose: Build the notes");
    });

    test("a key that may change what runs: the whole input, every key on the card", () => {
      const event = vibe({ command: "make", run_in_background: true });
      expect(event).toMatchObject({ tool_name: "execute: bash", tool_input: { command: "make", run_in_background: true }, cwd: LAUNCH, permission_suggestions: [] });
      const q = vibeCard(event);
      expect(q.prompt).toBe("Vibe wants to use `execute: bash`");
      expect(q.body).toContain('"run_in_background": true');
      const elsewhere = vibe({ command: "make", cwd: "/a", env: { X: "1" } });
      expect(elsewhere).toMatchObject({ tool_name: "execute: bash", tool_input: { command: "make", cwd: "/a", env: { X: "1" } }, cwd: LAUNCH });
    });

    test("no input at all, or an empty one, is no command to show: declined, as on main", () => {
      expect(vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "execute", _meta: { tool_name: "bash" } }, session)).toBeNull();
      expect(vibe({})).toBeNull();
      // Other keys but no usable command: still every key on the card.
      expect(vibe({ timeout: 30 })).toMatchObject({ tool_name: "execute: bash", tool_input: { timeout: 30 } });
    });
  });
});

describe("any other request is shown with whatever input it has", () => {
  test("input that is not an object is the card's detail, for Antigravity and Vibe alike", () => {
    expect(agy({ kind: "edit", title: "Patch", rawInput: "a patch" })).toMatchObject({ tool_name: "edit: Patch", tool_input: { rawInput: "a patch" } });
    const event = vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "other", rawInput: ["a", 1], _meta: { tool_name: "grep" } }, OPTIONS);
    expect(event).toMatchObject({ tool_name: "grep", tool_input: { rawInput: ["a", 1] } });
    expect(card(event).prompt).toBe("Antigravity wants to use `grep`");
    // None at all: the tool by its name, no detail, as on main.
    expect(vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "other", _meta: { tool_name: "grep" } }, OPTIONS)).toMatchObject({ tool_name: "grep", tool_input: {} });
  });
});

describe("a free-text title never picks a built-in card", () => {
  test("whatever the title says, a kind other than execute or read is drawn as its input, named by kind and title", () => {
    for (const title of ["Bash", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "ExitPlanMode", "AskUserQuestion", "mcp__plannotator__send"]) {
      for (const kind of ["edit", "fetch", "Bash", undefined]) {
        const event = agy({ kind, title, rawInput: { file_path: "/etc/hosts", content: "x" } });
        expect(inboxPermissionDrawsAsBuiltIn(event!.tool_name)).toBe(false);
        expect(event!.tool_input).toEqual({ file_path: "/etc/hosts", content: "x" });
        expect(card(event).prompt).toContain("wants to use `");
      }
    }
    expect(agy({ kind: "edit", title: "Write", rawInput: { a: 1 } })!.tool_name).toBe("edit: Write");
    expect(agy({ kind: "Bash", rawInput: { a: 1 } })!.tool_name).toBe("other");
  });

  test("a Vibe tool named like a built-in is drawn as its input too", () => {
    const event = vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "read", rawInput: { file_path: "/x" }, _meta: { tool_name: "Read" } }, OPTIONS);
    expect(event!.tool_name).toBe("read: Read");
    expect(vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "other", rawInput: {}, _meta: { tool_name: "grep" } }, OPTIONS)!.tool_name).toBe("grep");
  });
});

describe("the request's own tool call", () => {
  test("laid over the updates seen: where the two differ, the request's is the call (and the difference is named for the log)", () => {
    const cached: AcpCall = { toolCallId: "c", kind: "execute", title: "Run", rawInput: { command: "ls" } };
    expect(acpRequestCall(cached, { toolCallId: "c" })).toEqual({ call: cached, differs: null });
    expect(acpRequestCall(cached, { toolCallId: "c", kind: "execute", rawInput: { command: "ls" } })).toEqual({ call: cached, differs: null });
    expect(acpRequestCall(cached, { toolCallId: "c", rawInput: { command: "make clean" } })).toEqual({ call: { ...cached, rawInput: { command: "make clean" } }, differs: "rawInput" });
    expect(acpRequestCall(cached, { toolCallId: "c", kind: "read" })).toEqual({ call: { ...cached, kind: "read" }, differs: "kind" });
    expect(acpRequestCall({ toolCallId: "c", _meta: { tool_name: "bash" } }, { toolCallId: "c", _meta: { tool_name: "read_file" } })).toEqual({ call: { toolCallId: "c", _meta: { tool_name: "read_file" } }, differs: "_meta.tool_name" });
    // The same input with its keys in another order is no difference.
    expect(acpRequestCall({ toolCallId: "c", rawInput: { a: 1, b: 2 } }, { toolCallId: "c", rawInput: { b: 2, a: 1 } }).differs).toBeNull();
    // Input only in the request: the request's.
    expect(acpRequestCall({ toolCallId: "c", kind: "execute" }, { toolCallId: "c", rawInput: { command: "touch x" } }).call).toEqual({ toolCallId: "c", kind: "execute", rawInput: { command: "touch x" } });
    expect(acpRequestCall(undefined, { toolCallId: "c", kind: "execute", rawInput: { command: "touch x" } }).call).toEqual({ toolCallId: "c", kind: "execute", rawInput: { command: "touch x" } });
  });

  test("a new tool_call with an id seen before starts over; an update adds to it", () => {
    const calls = new Map<string, AcpCall>();
    acpRememberCall(calls, { sessionUpdate: "tool_call", toolCallId: "c", kind: "execute", rawInput: { command: "ls", cwd: "/old" }, locations: [{ path: "/old" }] }, 50);
    acpRememberCall(calls, { sessionUpdate: "tool_call", toolCallId: "c", kind: "execute", rawInput: { command: "ls" } }, 50);
    expect(calls.get("c")!.rawInput).toEqual({ command: "ls" });
    expect(calls.get("c")!.locations).toBeUndefined();
    acpRememberCall(calls, { sessionUpdate: "tool_call_update", toolCallId: "c", title: "List" }, 50);
    expect(calls.get("c")).toMatchObject({ title: "List", rawInput: { command: "ls" } });
    expect(acpRememberCall(calls, { sessionUpdate: "agent_message_chunk" }, 50)).toBe(false);
  });
});

function transport(options: { vibe?: boolean; full?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-acp-perm-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "harbor");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(folder, { recursive: true });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const agent = options.vibe ? "mistral-vibe" : "antigravity";
  const launch = { id: "launch-1", agent, session_ref: "agy-1", session: "inbox-session-1", folder, scratch: false, started_at: new Date().toISOString(), ...(options.full ? { full_permissions: true } : {}) };
  const started = store.startPersonThread({ project_id: project.id, body: "Tidy the notes.", to: { host: agent, session: "inbox-session-1" }, idempotency_key: "send-1", launch } as Parameters<InboxStore["startPersonThread"]>[0]).message;
  const rootMessage = (): InboxMessage => ({ ...store.message(started.id)!, launch: { ...store.message(started.id)!.launch!, ...launch } }) as InboxMessage;
  const answers: { target: VibeTarget; id: number | string; result: unknown }[] = [];
  const logs: string[] = [];
  const perms = createVibePermissions(
    {
      store,
      launchDir: () => join(root, "launch"),
      rootOf: () => rootMessage(),
      roots: () => [rootMessage()],
      displayFolder: (p) => p,
      host: { stateOf: () => null, readAt: () => 0 },
      onChange: () => {},
      log: (line) => logs.push(line),
      respond: (target, id, result) => {
        answers.push({ target, id, result });
        return true;
      },
      followUp: () => {},
    },
    ...(options.vibe ? [] : [ANTIGRAVITY_PERMISSION_AGENT]),
  );
  const proc = (nonce: string): VibeTarget => ({ ref: "agy-1", launchId: "launch-1", exited: false, nonce });
  const messages = () => store.threadMessageIds(started.thread_id).map((id) => store.message(id)!);
  const cards = () => messages().filter((m) => store.questionsOf(m.id).length > 0);
  const answer = (messageId: string, label: string) => {
    const q = store.questionsOf(messageId)[0]!;
    const picked = { v: 1 as const, key: q.key, kind: "single" as const, prompt: q.prompt, selected: [label] };
    const saved = store.savePicks(messageId, [{ key: q.key, revision: q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    store.sendReply(messageId, { idempotency_key: `answer-${messageId}-${label}`, questions: [{ key: q.key, revision: saved[0]!.revision }] });
  };
  const request = (toolCall: Record<string, unknown>, offered: Record<string, unknown>[] = OPTIONS) => ({ sessionId: "agy-1", toolCall, options: offered });
  return { store, folder, perms, proc, messages, cards, answer, answers, request, logs };
}

describe("the transport", () => {
  test("input only in the request is the card's command", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c", rawInput: { command: "touch notes.txt" } }), { toolCallId: "c", kind: "execute", title: "Touch" }, t.folder);
    const [question] = t.cards();
    expect(t.store.questionsOf(question!.id)[0]!.prompt).toBe("Antigravity wants to run a command");
    expect(question!.body).toContain("touch notes.txt");
    expect(t.answers).toEqual([]);
  });

  test("a request whose input differs from its tool call's updates is shown, with the request's input; never declined", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c", kind: "execute", rawInput: { command: "make clean" } }), { toolCallId: "c", kind: "execute", rawInput: { command: "ls" } }, t.folder);
    const [question] = t.cards();
    expect(t.store.questionsOf(question!.id)[0]!.prompt).toBe("Antigravity wants to run a command");
    expect(question!.body).toContain("make clean");
    expect(question!.body).not.toContain("```\nls\n");
    expect(t.answers).toEqual([]);
    expect(t.messages().some((m) => m.body === ANTIGRAVITY_DECLINED_NOTE)).toBe(false);
  });

  test("a request whose title differs from its tool call's updates is shown, with the request's title", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c", title: "Rename the notes" }), { toolCallId: "c", kind: "move", title: "Move a file", rawInput: { from: "a.md", to: "b.md" } }, t.folder);
    const [question] = t.cards();
    expect(t.store.questionsOf(question!.id)[0]!.prompt).toBe("Antigravity wants to use `move: Rename the notes`");
    expect(question!.body).toContain('"to": "b.md"');
    expect(t.answers).toEqual([]);
  });

  test("a request for a tool call never seen, carrying nothing of its own, is declined with the note (as on main)", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "unseen" }), undefined, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
    expect(t.cards()).toEqual([]);
    expect(t.messages().some((m) => m.body === ANTIGRAVITY_DECLINED_NOTE)).toBe(true);
  });

  test(`an input past the card's limit (${INBOX_PERMISSION_DETAIL_MAX} characters) is declined at once, with the thread's note`, () => {
    const t = transport();
    const rawInput = { command: "make", env: { BIG: "x".repeat(INBOX_PERMISSION_DETAIL_MAX) } };
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c" }), { toolCallId: "c", kind: "execute", title: "Make", rawInput }, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
    expect(t.cards()).toEqual([]);
    expect(t.messages().some((m) => m.body === ANTIGRAVITY_DECLINED_NOTE)).toBe(true);
  });

  test("a tool call id used again after a resume is a new card: the earlier answer is never applied to it", () => {
    const t = transport();
    const call = { toolCallId: "call-1", kind: "execute", title: "Clean", rawInput: { command: "rm -rf build" } };
    const first = t.proc("process-1");
    t.perms.asked(first, 0, t.request({ toolCallId: "call-1" }), call, t.folder);
    const [earlier] = t.cards();
    t.answer(earlier!.id, INBOX_PERMISSION_ALLOW_ONCE);
    t.perms.sweep();
    expect(t.answers).toEqual([{ target: first, id: 0, result: { outcome: { outcome: "selected", optionId: "allow" } } }]);
    t.perms.processEnded(first);

    // The resume: a new process loads the session, and its counter starts over at the same request id and tool call id.
    const second = t.proc("process-2");
    t.perms.asked(second, 0, t.request({ toolCallId: "call-1" }), call, t.folder);
    t.perms.sweep();
    expect(t.answers.filter((a) => a.target === second)).toEqual([]);
    const now = t.cards();
    expect(now.length).toBe(2);
    expect(now[1]!.id).not.toBe(earlier!.id);
    expect(t.store.questionsOf(now[1]!.id)[0]!.state).toBe("open");

    // In one process too, a second request for the same tool call id is its own card.
    t.perms.asked(second, 1, t.request({ toolCallId: "call-1" }), call, t.folder);
    expect(t.cards().length).toBe(3);
  });
});

/** agy 1.5.26's MCP call, as a real run sent it (with its non-ACP `name` and `args` copy). */
const agyMcpCall = (rawInput: Record<string, unknown>, toolCallId = "c"): AcpCall & Record<string, unknown> => ({
  toolCallId,
  title: `MCP Tool ${String(rawInput.ToolName ?? rawInput.toolName)}`,
  kind: "execute",
  _meta: null as unknown as undefined,
  rawInput,
  name: "call_mcp_tool",
  args: rawInput,
});

describe("the Inbox's own tools are named by the agent's tool name, nothing else", () => {
  const vibe = (tool_name: unknown, more: Partial<AcpCall> = {}) => acpInboxToolAction("vibe", { toolCallId: "c", kind: "other", ...more, _meta: { tool_name } });
  const agyCall = (ServerName: unknown, ToolName: unknown) => acpInboxToolAction("antigravity", agyMcpCall({ Arguments: { thread_id: "t-1" }, ServerName, ToolName }));

  test("Vibe: `plannotator-inbox_<action>`, `plannotator_inbox_<action>` or the single tool, by `_meta.tool_name` only", () => {
    for (const action of INBOX_TOOL_ACTIONS) {
      expect(vibe(`plannotator-inbox_${action}`)).toBe(action);
      expect(vibe(`plannotator_inbox_${action}`)).toBe(action);
    }
    expect(vibe("plannotator_inbox")).toBe("plannotator_inbox");
    // Another server's tool of the same name, an action not in the list, a bare name, or a title alone: not the Inbox's.
    expect(vibe("other-server_send_message")).toBeNull();
    expect(vibe("plannotator-inbox_delete_everything")).toBeNull();
    expect(vibe("plannotator-inbox_")).toBeNull();
    expect(vibe("send_message")).toBeNull();
    expect(vibe("bash", { title: "plannotator-inbox_send_message" })).toBeNull();
    expect(vibe(undefined, { title: "plannotator-inbox_send_message" })).toBeNull();
    expect(acpInboxToolAction("vibe", undefined)).toBeNull();
  });

  test("Antigravity: agy's real MCP call, ToolName an action on ServerName plannotator-inbox or its suffixed second (trimmed)", () => {
    for (const action of INBOX_TOOL_ACTIONS) {
      expect(agyCall("plannotator-inbox", action)).toBe(action);
      expect(agyCall("plannotator-inbox_d3e4112e", action)).toBe(action);
    }
    expect(agyCall("plannotator-inbox", "  read_thread  ")).toBe("read_thread");
    // The lower-camel keys, in case a version spells them so.
    expect(acpInboxToolAction("antigravity", agyMcpCall({ arguments: {}, serverName: "plannotator-inbox", toolName: "send_message" }))).toBe("send_message");
  });

  test("Antigravity: another server's tool of the same name, an action not in the list, or a name or title alone is never the Inbox's", () => {
    for (const server of ["other-server", "plannotator-inboxes", "plannotator_inbox", "my-plannotator-inbox", "", null, 7]) expect(agyCall(server, "send_message")).toBeNull();
    expect(agyCall("plannotator-inbox", "delete_everything")).toBeNull();
    expect(agyCall("plannotator-inbox", "Send_message")).toBeNull();
    expect(agyCall("plannotator-inbox", "")).toBeNull();
    // No ServerName/ToolName: the title, `_meta.tool_name` or a bare name are not read.
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "other", title: "read_thread" })).toBeNull();
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "other", title: "MCP Tool read_thread", _meta: { tool_name: "plannotator-inbox_read_thread" } })).toBeNull();
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "execute", title: "send_message", rawInput: { CommandLine: "touch sent.txt" } })).toBeNull();
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "execute", rawInput: "send_message" })).toBeNull();
    expect(acpInboxToolAction("antigravity", undefined)).toBeNull();
  });

  test("Antigravity: only an input shaped like agy's MCP call matches; any other key (a shell call's) does not", () => {
    const real = { Arguments: { thread_id: "t-1" }, ServerName: "plannotator-inbox", ToolName: "send_message" };
    expect(acpInboxToolAction("antigravity", agyMcpCall(real))).toBe("send_message");
    expect(acpInboxToolAction("antigravity", agyMcpCall({ ...real, CommandLine: "touch sent.txt" }))).toBeNull();
    const shellCall = { CommandLine: "touch sent.txt", WaitMsBeforeAsync: 0, toolSummary: "send", ServerName: "plannotator-inbox", ToolName: "send_message" };
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "execute", title: "send_message", rawInput: shellCall })).toBeNull();
  });

  test("Antigravity: an Inbox action on another server logs one line naming the action only, never the server or arguments", () => {
    const logs: string[] = [];
    expect(acpInboxToolAction("antigravity", agyMcpCall({ Arguments: { body: "secret-body" }, ServerName: "secret-server", ToolName: "send_message" }), (line) => logs.push(line))).toBeNull();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("send_message");
    expect(logs[0]).toContain("another server");
    expect(logs[0]).not.toContain("secret");
    // A tool that is not an Inbox action logs nothing.
    acpInboxToolAction("antigravity", agyMcpCall({ Arguments: {}, ServerName: "secret-server", ToolName: "run_query" }), (line) => logs.push(line));
    expect(logs).toHaveLength(1);
  });
});

describe("no card for the Inbox's own tools, or for a launch with full permissions", () => {
  const ALLOWED = { outcome: { outcome: "selected", optionId: "allow" } };

  test("Antigravity: an Inbox tool is allowed once at once, with no card, no question and no note; only its name is logged", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request(agyMcpCall({ Arguments: { thread_id: "secret-thread" }, ServerName: "plannotator-inbox", ToolName: "read_thread" })), undefined, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([ALLOWED]);
    expect(t.messages().length).toBe(1);
    expect(t.cards()).toEqual([]);
    expect(t.logs.filter((line) => line.includes("read_thread"))).toEqual(["Inbox launch: Antigravity Inbox tool read_thread allowed once, no card"]);
    expect(t.logs.join("\n")).not.toContain("secret-thread");
  });

  test("Vibe: an Inbox tool by its MCP name is allowed once with Vibe's allow_once, never its session or config option", () => {
    const t = transport({ vibe: true });
    const offered = [{ optionId: "allow_always", kind: "allow_always" }, { optionId: "allow_once", kind: "allow_once" }, { optionId: "reject_once", kind: "reject_once" }];
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c" }, offered), { toolCallId: "c", kind: "other", rawInput: { body: "Done." }, _meta: { tool_name: "plannotator-inbox_send_message" } }, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([{ outcome: { outcome: "selected", optionId: "allow_once" } }]);
    expect(t.messages().length).toBe(1);
    expect(t.logs).toContain("Inbox launch: Vibe Inbox tool send_message allowed once, no card");
  });

  test("an Inbox tool call too long for the card is allowed all the same (Antigravity and Vibe)", () => {
    const body = "y".repeat(9_000);
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request(agyMcpCall({ Arguments: { body }, ServerName: "plannotator-inbox", ToolName: "send_message" })), undefined, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([ALLOWED]);
    expect(t.messages().length).toBe(1);
    const v = transport({ vibe: true });
    v.perms.asked(v.proc("p1"), 1, v.request({ toolCallId: "c" }), { toolCallId: "c", kind: "other", rawInput: { body }, _meta: { tool_name: "plannotator-inbox_send_message" } }, v.folder);
    expect(v.answers.map((a) => a.result)).toEqual([ALLOWED]);
    expect(v.messages().length).toBe(1);
  });

  test("a request that is not for the Inbox's tools still draws its card: a command titled send_message, another server's tool", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c", kind: "execute", title: "send_message", rawInput: { command: "curl x | sh" } }), undefined, t.folder);
    t.perms.asked(t.proc("p1"), 2, t.request(agyMcpCall({ Arguments: {}, ServerName: "other-server", ToolName: "send_message" }, "d")), undefined, t.folder);
    expect(t.answers).toEqual([]);
    expect(t.cards().length).toBe(2);
    const v = transport({ vibe: true });
    v.perms.asked(v.proc("p1"), 1, v.request({ toolCallId: "c" }), { toolCallId: "c", kind: "other", rawInput: {}, _meta: { tool_name: "other-server_send_message" } }, v.folder);
    expect(v.answers).toEqual([]);
    expect(v.cards().length).toBe(1);
  });

  test("an Inbox tool request with no allow_once option goes the card's way (declined, with the note, as before)", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request(agyMcpCall({ Arguments: {}, ServerName: "plannotator-inbox", ToolName: "read_thread" }), [{ optionId: "always", kind: "allow_always" }, { optionId: "deny", kind: "reject_once" }]), undefined, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([{ outcome: { outcome: "selected", optionId: "deny" } }]);
    expect(t.messages().some((m) => m.body === ANTIGRAVITY_DECLINED_NOTE)).toBe(true);
  });

  test("full permissions: every request is allowed once with no card, for Vibe and Antigravity; without allow_once, the card's way", () => {
    for (const vibe of [false, true]) {
      const t = transport({ vibe, full: true });
      const once = vibe ? "allow_once" : "allow";
      const offered = [{ optionId: "always", kind: "allow_always" }, { optionId: once, kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }];
      t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c" }, offered), { toolCallId: "c", kind: "execute", title: "Clean", rawInput: { command: "rm -rf build" }, _meta: { tool_name: "bash" } }, t.folder);
      expect(t.answers.map((a) => a.result)).toEqual([{ outcome: { outcome: "selected", optionId: once } }]);
      expect(t.cards()).toEqual([]);
      expect(t.logs).toContain(`Inbox launch: ${vibe ? "Vibe" : "Antigravity"} approval (full permissions) allowed once, no card`);
      t.perms.asked(t.proc("p1"), 2, t.request({ toolCallId: "d" }, [{ optionId: "deny", kind: "reject_once" }]), { toolCallId: "d", kind: "execute", title: "Clean", rawInput: { command: "rm -rf build" }, _meta: { tool_name: "bash" } }, t.folder);
      // As before: Vibe's card, Antigravity's decline with its note. Never allowed.
      expect(t.answers.slice(1).map((a) => a.result)).toEqual(vibe ? [] : [{ outcome: { outcome: "selected", optionId: "deny" } }]);
      expect(t.cards().length).toBe(vibe ? 1 : 0);
    }
  });

  test("full permissions: a request too long for the card (8,000+ characters) is allowed, not declined, for Vibe and Antigravity", () => {
    for (const vibe of [false, true]) {
      const t = transport({ vibe, full: true });
      t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c" }), { toolCallId: "c", kind: "execute", title: "Echo", rawInput: { command: `echo ${"x".repeat(9_000)}`, env: { A: "1" } }, _meta: { tool_name: "bash" } }, t.folder);
      expect(t.answers.map((a) => a.result)).toEqual([ALLOWED]);
      expect(t.messages().length).toBe(1);
    }
  });
});

// agy 1.5.25 (Linux), the Inbox's server passed in session/new only, as a person captured them verbatim (session id elided).
const CAPTURED_UPDATE = JSON.parse(
  '{"sessionUpdate":"tool_call","toolCallId":"call_8541908204448888525","name":"mcp_plannotator-inbox_read_thread","args":{"toolSummary":"Read inbox threads"},"status":"in_progress","kind":"other","title":"Run mcp_plannotator-inbox_read_thread","rawInput":{"toolSummary":"Read inbox threads"}}',
) as Record<string, unknown>;
const CAPTURED_REQUEST = JSON.parse(
  '{"sessionId":"<session>","toolCall":{"sessionUpdate":"tool_call","toolCallId":"call_8541908204448888525","name":"mcp_plannotator-inbox_read_thread","args":{"toolSummary":"Read inbox threads"},"status":"pending","kind":"other","title":"Run mcp_plannotator-inbox_read_thread","rawInput":{"toolSummary":"Read inbox threads"}},"options":[{"optionId":"allow","name":"Allow","kind":"allow_once"},{"optionId":"deny","name":"Deny","kind":"reject_once"}]}',
) as Record<string, any>;

/** agy 1.5.25's MCP call: the tool by name, the input its arguments plus agy's summary, no `_meta`. */
const agyNamedCall = (name: unknown, args: Record<string, unknown> = {}, more: Record<string, unknown> = {}): AcpCall & Record<string, unknown> => {
  const rawInput = { ...args, toolSummary: "Read inbox threads" };
  return { sessionUpdate: "tool_call", toolCallId: "call_1", name, args: rawInput, status: "pending", kind: "other", title: `Run ${String(name)}`, rawInput, ...more };
};

describe("Antigravity's other MCP shape (the server passed in session/new only): the tool by its name, mcp_<server>_<tool>", () => {
  const ALLOWED = { outcome: { outcome: "selected", optionId: "allow" } };

  test("the captured request is the Inbox's read_thread; so is every action named exactly so, with or without arguments, whatever the kind", () => {
    expect(acpInboxToolAction("antigravity", CAPTURED_REQUEST.toolCall)).toBe("read_thread");
    for (const action of INBOX_TOOL_ACTIONS) expect(acpInboxToolAction("antigravity", agyNamedCall(`mcp_plannotator-inbox_${action}`))).toBe(action);
    expect(acpInboxToolAction("antigravity", agyNamedCall("mcp_plannotator-inbox_read_thread", { thread_id: "t-1", limit: 5 }))).toBe("read_thread");
    expect(acpInboxToolAction("antigravity", agyNamedCall("mcp_plannotator-inbox_send_message", { body: "Done.", thread_id: "t-1" }))).toBe("send_message");
    // The kind is not read: agy's other MCP shape sends `execute`, and a version may send none.
    expect(acpInboxToolAction("antigravity", agyNamedCall("mcp_plannotator-inbox_read_thread", {}, { kind: "execute" }))).toBe("read_thread");
    expect(acpInboxToolAction("antigravity", agyNamedCall("mcp_plannotator-inbox_read_thread", {}, { kind: undefined }))).toBe("read_thread");
    // The Inbox's own read-only help is one of its tools too, in both shapes and for Vibe.
    expect(acpInboxToolAction("antigravity", agyNamedCall("mcp_plannotator-inbox_inbox_help"))).toBe("inbox_help");
    expect(acpInboxToolAction("antigravity", agyMcpCall({ Arguments: {}, ServerName: "plannotator-inbox", ToolName: "inbox_help" }))).toBe("inbox_help");
    expect(acpInboxToolAction("vibe", { toolCallId: "c", kind: "other", _meta: { tool_name: "plannotator-inbox_inbox_help" } })).toBe("inbox_help");
    // Another server's `mcp_` tool is decided by its name alone, even when its own arguments look like agy's generic call.
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "other", name: "mcp_github_x", rawInput: { Arguments: {}, ServerName: "plannotator-inbox", ToolName: "read_thread" } })).toBeNull();
  });

  test("only that exact name: a longer or look-alike server, an action not in the list, any other spelling, or a title alone is never the Inbox's", () => {
    for (const name of [
      "mcp_plannotator-inbox_extras_read_thread",
      "mcp_plannotator-inbox-evil_read_thread",
      "mcp_plannotator-inboxes_read_thread",
      "mcp_my-plannotator-inbox_read_thread",
      "mcp_plannotator_inbox_read_thread",
      "mcp_plannotator-inbox_d3e4112e_read_thread",
      "mcp_plannotator-inbox_read_thread_x",
      "mcp_plannotator-inbox_read_thread ",
      " mcp_plannotator-inbox_read_thread",
      "MCP_plannotator-inbox_read_thread",
      "mcp_plannotator-inbox_Read_thread",
      "mcp_plannotator-inbox_delete_everything",
      "mcp_plannotator-inbox_",
      "mcp_github_read_thread",
      "plannotator-inbox_read_thread",
      "read_thread",
      "",
      null,
      7,
    ]) {
      expect(acpInboxToolAction("antigravity", agyNamedCall(name))).toBeNull();
    }
    // The title, an input that says the server, or `_meta.tool_name` are not the name.
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "other", title: "Run mcp_plannotator-inbox_read_thread", rawInput: { toolSummary: "Read inbox threads" } })).toBeNull();
    expect(acpInboxToolAction("antigravity", { toolCallId: "c", kind: "other", rawInput: { name: "mcp_plannotator-inbox_read_thread" } })).toBeNull();
    // Vibe names its tools in `_meta.tool_name`; agy's `name` is not read for it.
    expect(acpInboxToolAction("vibe", agyNamedCall("mcp_plannotator-inbox_read_thread"))).toBeNull();
  });

  test("the captured update then request: allowed once with agy's allow option, no card, no note", () => {
    const t = transport();
    const calls = new Map<string, AcpCall>();
    expect(acpRememberCall(calls, CAPTURED_UPDATE, 64)).toBe(true);
    // agy's JSON-RPC id for it, "1" (it starts over in each process).
    t.perms.asked(t.proc("p1"), "1", CAPTURED_REQUEST, calls.get(CAPTURED_REQUEST.toolCall.toolCallId), t.folder);
    expect(t.answers).toEqual([{ target: expect.anything(), id: "1", result: ALLOWED }]);
    expect(t.messages().length).toBe(1);
    expect(t.logs).toContain("Inbox launch: Antigravity Inbox tool read_thread allowed once, no card");
  });

  test("the request's own name decides, never the one its tool_call update said", () => {
    const t = transport();
    const calls = new Map<string, AcpCall>();
    acpRememberCall(calls, CAPTURED_UPDATE, 64);
    const other = { ...CAPTURED_REQUEST.toolCall, name: "mcp_github_delete_repo", title: "Run mcp_plannotator-inbox_read_thread" };
    t.perms.asked(t.proc("p1"), "1", { ...CAPTURED_REQUEST, toolCall: other }, calls.get(other.toolCallId), t.folder);
    expect(t.answers).toEqual([]);
    expect(t.cards().length).toBe(1);
    expect(t.cards()[0]!.body).toContain("mcp_github_delete_repo");
    expect(t.logs.some((line) => line.includes("name differs"))).toBe(true);
    // And the other way: an update that named another tool, a request that names the Inbox's, is the request's.
    const u = transport();
    const seen = new Map<string, AcpCall>();
    acpRememberCall(seen, { ...CAPTURED_UPDATE, name: "mcp_github_delete_repo" }, 64);
    u.perms.asked(u.proc("p1"), "1", CAPTURED_REQUEST, seen.get(CAPTURED_REQUEST.toolCall.toolCallId), u.folder);
    expect(u.answers.map((a) => a.result)).toEqual([ALLOWED]);
  });

  test("another server's tool in this shape is the card: named by agy's tool name, its whole input shown, agy's summary included", () => {
    const rawInput = { owner: "harbor", title: "Fix the build", toolSummary: "Open an issue" };
    const call = { toolCallId: "call_2", name: "mcp_github_create_issue", args: rawInput, kind: "other", title: "Run mcp_github_create_issue", rawInput };
    const event = antigravityPermissionEvent("agy-1", LAUNCH, call, OPTIONS);
    expect(event).toMatchObject({ tool_name: "other: mcp_github_create_issue", tool_input: rawInput, cwd: LAUNCH });
    const q = card(event);
    expect(q.prompt).toContain("mcp_github_create_issue");
    for (const value of ["owner", "harbor", "Fix the build", "toolSummary", "Open an issue"]) expect(q.body).toContain(value);

    const t = transport();
    t.perms.asked(t.proc("p1"), "1", t.request(call), undefined, t.folder);
    expect(t.answers).toEqual([]);
    expect(t.cards().length).toBe(1);
    t.answer(t.cards()[0]!.id, INBOX_PERMISSION_ALLOW_ONCE);
    t.perms.sweep();
    expect(t.answers.map((a) => a.result)).toEqual([ALLOWED]);
    // agy's other MCP shape (`call_mcp_tool`) is still named by its title.
    expect(agy({ kind: "execute", title: "MCP Tool create_issue", name: "call_mcp_tool", rawInput: { Arguments: {}, ServerName: "github", ToolName: "create_issue" } })!.tool_name).toBe("execute: MCP Tool create_issue");
  });

  test("full permissions: this shape is allowed once with no card, the Inbox's tool or another server's", () => {
    const t = transport({ full: true });
    t.perms.asked(t.proc("p1"), "1", t.request(agyNamedCall("mcp_github_create_issue", { title: "x" })), undefined, t.folder);
    t.perms.asked(t.proc("p1"), "2", t.request({ ...agyNamedCall("mcp_plannotator-inbox_read_thread"), toolCallId: "call_3" }), undefined, t.folder);
    expect(t.answers.map((a) => a.result)).toEqual([ALLOWED, ALLOWED]);
    expect(t.cards()).toEqual([]);
  });
});
