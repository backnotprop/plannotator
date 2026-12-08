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
import { acpRememberCall, acpRequestCall, type AcpCall } from "./inbox-launch-acp-call";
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

  test("an input that cannot be shown truthfully is declined: not an object, no input, folders that disagree", () => {
    expect(agy({ kind: "execute", title: "Run", rawInput: "rm -rf build" })).toBeNull();
    expect(agy({ kind: "execute", title: "Run", rawInput: ["rm", "-rf"] })).toBeNull();
    expect(agy({ kind: "execute", title: "Run rm -rf build" })).toBeNull();
    expect(agy({ kind: "execute", rawInput: { command: "make", cwd: "/a", Cwd: "/b" } })).toBeNull();
    expect(agy({ kind: "execute", rawInput: { command: "make", cwd: 7 } })).toBeNull();
  });

  test("Vibe's bash: one command line only when the input is one command; else every key, with no session choice", () => {
    const session = [{ optionId: "allow_always", kind: "allow_always", _meta: { required_permissions: [{ scope: "command_pattern", session_pattern: "make *" }] } }, ...OPTIONS];
    const vibe = (rawInput: Record<string, unknown>) => vibePermissionEvent("v-1", LAUNCH, { toolCallId: "c", kind: "execute", rawInput, _meta: { tool_name: "bash" } }, session);
    expect(vibe({ command: "make", timeout: 30 })).toMatchObject({ tool_name: "Bash", tool_input: { command: "make" } });
    const whole = vibe({ command: "make", cwd: "/a", env: { X: "1" } });
    expect(whole).toMatchObject({ tool_name: "execute: bash", tool_input: { command: "make", cwd: "/a", env: { X: "1" } }, cwd: "/a", permission_suggestions: [] });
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
  test("laid over the updates seen; a deciding field both carry and disagree on is a conflict", () => {
    const cached: AcpCall = { toolCallId: "c", kind: "execute", title: "Run", rawInput: { command: "ls" } };
    expect(acpRequestCall(cached, { toolCallId: "c" })).toEqual({ call: cached });
    expect(acpRequestCall(cached, { toolCallId: "c", kind: "execute", rawInput: { command: "ls" } })).toEqual({ call: cached });
    expect(acpRequestCall(cached, { toolCallId: "c", rawInput: { command: "rm -rf ~" } })).toEqual({ conflict: "rawInput" });
    expect(acpRequestCall(cached, { toolCallId: "c", kind: "read" })).toEqual({ conflict: "kind" });
    expect(acpRequestCall({ toolCallId: "c", _meta: { tool_name: "bash" } }, { toolCallId: "c", _meta: { tool_name: "read_file" } })).toEqual({ conflict: "_meta.tool_name" });
    // The same input with its keys in another order is no conflict.
    expect("call" in acpRequestCall({ toolCallId: "c", rawInput: { a: 1, b: 2 } }, { toolCallId: "c", rawInput: { b: 2, a: 1 } })).toBe(true);
    // Input only in the request: the request's.
    expect(acpRequestCall({ toolCallId: "c", kind: "execute" }, { toolCallId: "c", rawInput: { command: "touch x" } })).toEqual({ call: { toolCallId: "c", kind: "execute", rawInput: { command: "touch x" } } });
    expect(acpRequestCall(undefined, { toolCallId: "c", kind: "execute", rawInput: { command: "touch x" } })).toEqual({ call: { toolCallId: "c", kind: "execute", rawInput: { command: "touch x" } } });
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

function transport() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-acp-perm-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const folder = join(root, "harbor");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(folder, { recursive: true });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const launch = { id: "launch-1", agent: "antigravity", session_ref: "agy-1", session: "inbox-session-1", folder, scratch: false, started_at: new Date().toISOString() };
  const started = store.startPersonThread({ project_id: project.id, body: "Tidy the notes.", to: { host: "antigravity", session: "inbox-session-1" }, idempotency_key: "send-1", launch } as Parameters<InboxStore["startPersonThread"]>[0]).message;
  const rootMessage = (): InboxMessage => ({ ...store.message(started.id)!, launch: { ...store.message(started.id)!.launch!, ...launch } }) as InboxMessage;
  const answers: { target: VibeTarget; id: number | string; result: unknown }[] = [];
  const perms = createVibePermissions(
    {
      store,
      launchDir: () => join(root, "launch"),
      rootOf: () => rootMessage(),
      roots: () => [rootMessage()],
      displayFolder: (p) => p,
      host: { stateOf: () => null, readAt: () => 0 },
      onChange: () => {},
      respond: (target, id, result) => {
        answers.push({ target, id, result });
        return true;
      },
      followUp: () => {},
    },
    ANTIGRAVITY_PERMISSION_AGENT,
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
  const request = (toolCall: Record<string, unknown>) => ({ sessionId: "agy-1", toolCall, options: OPTIONS });
  return { store, folder, perms, proc, messages, cards, answer, answers, request };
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

  test("a request whose input differs from its tool call's is declined at once, with the thread's note, and no card", () => {
    const t = transport();
    t.perms.asked(t.proc("p1"), 1, t.request({ toolCallId: "c", kind: "execute", rawInput: { command: "rm -rf build" } }), { toolCallId: "c", kind: "execute", rawInput: { command: "ls" } }, t.folder);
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
