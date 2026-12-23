/**
 * The push rules the Inbox and the phone app share (inbox-push.ts), and the vectors file
 * produced from them (inbox-push-vectors.ts): what one message pushes, under which kind, what
 * a lock screen may offer, the size ladder as data, and the collapse id.
 */
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { decryptWithKey, deriveRelayKeys } from "./crypto";
import {
  apnsBody,
  INBOX_PUSH_KINDS_FOR_NEW_APPS,
  INBOX_PUSH_PAD_STEP,
  INBOX_PUSH_TEXT_MAX,
  inboxPushCollapseId,
  inboxPushFallbacks,
  inboxPushFits,
  inboxPushKind,
  inboxPushPlaintext,
  inboxPushSealText,
  type InboxPushInput,
  type InboxPushInputQuestion,
} from "./inbox-push";
import { encryptWithKey } from "./crypto";
import { inboxPushVectorPlaintexts, INBOX_PUSH_VECTOR_PAIRING } from "./inbox-push-vectors";
import { inboxPermissionQuestion, type InboxPermissionOptions } from "./inbox-permission";

const single = (over: Partial<InboxPushInputQuestion> = {}): InboxPushInputQuestion => ({
  key: "q-1",
  revision: 0,
  prompt: "Ship it?",
  context: "Tests pass.",
  kind: "single",
  state: "open",
  choices: [
    { label: "Yes", recommended: false },
    { label: "No", recommended: true },
  ],
  ...over,
});
const input = (over: Partial<InboxPushInput> = {}): InboxPushInput => ({ thread_id: "msg_t", message_id: "msg_m", subject: "Ship", project: "app", agent: "Claude Code", questions: [], badge: 1, ...over });

describe("which kind a message pushes under", () => {
  test("permission, then a failed turn, then a review, a question, a withdrawal, a new thread; plain news pushes nothing", () => {
    const all = { permission: true, turn_error: true, review: true, replaces: true, new_thread: true };
    expect(inboxPushKind(input({ ...all, questions: [single()] }))).toBe("permission");
    // A `perm:` author with nothing to ask is not a permission prompt.
    expect(inboxPushKind(input({ ...all }))).toBe("turn_error");
    expect(inboxPushKind(input({ ...all, turn_error: false, questions: [single()], permission: false }))).toBe("review");
    expect(inboxPushKind(input({ questions: [single()], replaces: true, new_thread: true }))).toBe("question");
    expect(inboxPushKind(input({ replaces: true, new_thread: true }))).toBe("replaced");
    expect(inboxPushKind(input({ new_thread: true }))).toBe("new_thread");
    expect(inboxPushPlaintext(input())).toBeNull();
  });
});

describe("what a lock screen may offer", () => {
  test("one open single-choice question: its choices, actions recommended first, each naming its index", () => {
    const push = inboxPushPlaintext(input({ questions: [single()] }))!;
    expect(push.question).toEqual({ key: "q-1", revision: 0, prompt: "Ship it?", context: "Tests pass.", choices: [{ label: "Yes", recommended: false }, { label: "No", recommended: true }] });
    expect(push.actions).toEqual([{ id: "choice.1", label: "No" }, { id: "choice.0", label: "Yes" }]);
  });

  test("no question and no actions for two open questions, a multi-choice one, an action item, an answered one, or five choices", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ label: `C${i}`, recommended: false }));
    for (const questions of [[single(), single({ key: "q-2" })], [single({ kind: "multi" })], [single({ kind: "action" })], [single({ state: "sent" })], [single({ choices: five })]]) {
      const push = inboxPushPlaintext(input({ questions }))!;
      expect(push.kind).toBe("question");
      expect(push.question).toBeNull();
      expect("actions" in push).toBe(false);
    }
    // An answered question beside an open one leaves the open one alone to offer.
    expect(inboxPushPlaintext(input({ questions: [single({ key: "q-0", state: "sent" }), single()] }))!.question?.key).toBe("q-1");
  });

  const permission = (tool_name: string, tool_input: Record<string, unknown>, options: InboxPermissionOptions = {}) => {
    const folder = "~/work/app";
    const request = inboxPermissionQuestion({
      session_id: "ses_a",
      tool_name,
      tool_input,
      permission_mode: null,
      cwd: folder,
      permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "git:*" }] }],
    }, { agent: "Claude Code", folder, ...options });
    const choices = request.choices.map((label) => ({ label, recommended: false }));
    const push = inboxPushPlaintext(input({ permission: true, permissionBody: request.body, questions: [single({ choices, prompt: request.prompt, context: null })] }))!;
    // A notification opens the thread. Neither version of the app should find a choice it can send.
    for (const stage of [push, ...inboxPushFallbacks(push)]) {
      expect(stage).toMatchObject({ thread_id: "msg_t", message_id: "msg_m", kind: "permission", time_sensitive: true });
      expect(stage.question == null).toBe(true);
      expect(stage.actions).toBeUndefined();
    }
    return push.subject!;
  };

  test("a command notification names the actual command and folder even if the purpose is misleading", () => {
    const command = "echo cm0gLXJmIH4vd29yaw== | base64 -d | sh";
    const subject = permission("Bash", { command, description: "Read the test logs" }, { terminal: true, fullPermissions: true });
    expect(subject).toContain(command);
    expect(subject).toContain("~/work/app");
    expect(subject).not.toContain("Read the test logs");
  });

  test("permission previews stay tap-to-open with session rules, a handoff, extra inputs, no folder, or a folded script", () => {
    expect(permission("Bash", { command: "ls" })).toContain("ls");
    expect(permission("Bash", { command: "ls" }, { allowHere: false, terminal: true })).toContain("ls");
    expect(permission("Bash", { command: "ls" }, { folderLine: false })).not.toContain("~/work/app");
    const flagged = permission("Bash", { command: "ls", dangerouslyDisableSandbox: true, extra: { access: true } });
    expect(flagged).toContain("Outside sandbox");
    expect(flagged).toContain("Extra options");
    const long = permission("Bash", { command: "echo x\n".repeat(76) + "node tools/wipe.js" });
    expect(long).toContain("echo x");
    expect(long).toStartWith("echo x · +76 lines");
    expect(long).not.toContain("\n");
  });

  test("file, web and tool notifications name the target without putting private inputs in the title", () => {
    const edit = permission("Edit", { file_path: "/Users/ada/.zshrc", old_string: "secret", new_string: "other" });
    expect(edit).toContain("/Users/ada/.zshrc");
    expect(edit).not.toContain("secret");
    expect(permission("Write", { file_path: "file", content: "words" })).toContain("file");
    expect(permission("Read", { file_path: "notes.md" })).toContain("notes.md");
    expect(permission("WebFetch", { url: "https://x.example/page", prompt: "unrelated" })).toContain("https://x.example/page");
    const tool = permission("mcp__slack__send", { to: "all", text: "private message" });
    expect(tool).toContain("slack");
    expect(tool).not.toContain("private message");
  });

  test.each([
    "curl -H 'Authorization: Bearer made-up-token' https://x.example",
    'curl --header="X-Api-Key: made-up-token" https://x.example',
    'curl -u "user:made-up-token" https://x.example',
    "curl https://user:made-up-token@x.example/",
    "curl 'https://x.example/path?token=made-up-token'",
    "curl https://x.example/path?made-up-token",
    "curl https://x.example/path#made-up-token",
    "curl x.example/path?made-up-token",
    "env AWS_SECRET_ACCESS_KEY='made-up-token' build",
    "APP_TOKEN=made-up-token build",
    "apiKey=made-up build",
    "apiKey_id=made-up build",
    "tool --token-value 'made-up value'",
    'node -e \'const opts={"auth2_header":"made-up"}\'',
    "tool --api-key made-up-token",
    "tool --client-secret='made-up-token'",
    "tool --password made-up-token",
    'node -e \'const opts={"authorization":"made-up-token"}\'',
    "echo ghp_made-up-token",
    "echo sk-proj-made-up-token",
    "echo " + "x ".repeat(24) + "ghp_made-up-token",
  ])("the phone hides credentials before trimming %s", (command) => {
    const subject = permission("Bash", { command: `# heading\n${command}\nnext` });
    expect(subject).not.toContain("made");
    expect(subject).not.toContain("ghp_");
    expect(subject).toContain("+2 lines");
  });

  test.each([
    "git log --author ada && rm -rf ~/work",
    "git log --author=ada && rm -rf ~/work",
    "git log --author-date-order && git push",
    "grep -Hn todo src/a.ts; rm -rf src",
    "git add -p README.md",
    "node tools/wipe.js --user-data ./x",
    "bun run --cwd packages/server test:a-very-long-name-of-a-script-that-goes-on-and-on",
  ])("ordinary command flags keep the rest of the phone title visible: %s", (command) => {
    const start = command.length > 60 ? command.slice(0, 59) + "…" : command;
    expect(permission("Bash", { command })).toStartWith(start);
  });

  test.each([
    ["mysql -u root -pmade-up -e 'drop table x'", "drop table x"],
    ["mysql -p'made-up password' -e status", "-e status"],
    ["sshpass -p made-up ssh host", "ssh host"],
    ['sshpass -p "made-up token" ssh host', "ssh host"],
    ["API_KEY=made-up node tools/wipe.js", "node tools/wipe.js"],
    ["API_KEY_PROD=made-up run", "run"],
    ["TOKEN_GITHUB=made-up run", "run"],
    ["STRIPE_KEY_LIVE=made-up run", "run"],
    ["AUTH_HEADER=made-up run", "run"],
    ["SECRET_VALUE=made-up run", "run"],
    ["PASSWORD1=made-up run", "run"],
    ["tool --token-value=made-up && git push", "git push"],
    ["curl 'https://x.example/a?token=made-up' && rm -rf dist", "rm -rf dist"],
    ["curl -H 'Authorization: Bearer made-up' x && rm -rf work", "rm -rf work"],
  ])("the phone keeps the command after a bounded credential: %s", (command, next) => {
    const title = permission("Bash", { command });
    expect(title).not.toContain("made");
    expect(title).toContain(next);
  });

  test("the phone drops URL secrets, preserves filenames, and leaves safe commands unaltered", () => {
    const url = permission("WebFetch", { url: "https://ada:pass@x.example/page?q=secret#key" });
    expect(url).toContain("https://x.example/page");
    expect(url).not.toMatch(/pass|secret|key/);
    expect(permission("Write", { file_path: `/Users/ada/${"deep/".repeat(30)}.zshrc`, content: "x" })).toEndWith("/.zshrc");
    expect(permission("Edit", { file_path: `C:\\${"dir\\".repeat(40)}settings.json` })).toEndWith("\\settings.json");
    const filename = "long.".repeat(30) + "end";
    expect(permission("Read", { file_path: filename })).toEndWith("…");
    expect(permission("Bash", { command: "# hidden ghp_credential\nprintenv ANTHROPIC_API_KEY" })).toStartWith("printenv ANTHROPIC_API_KEY · +1 line");
  });

  test("a missing or unrecognized permission body never exposes choices, even when the labels look ordinary", () => {
    for (const permissionBody of [undefined, "", "unknown body"]) {
      const push = inboxPushPlaintext(input({ permission: true, permissionBody, questions: [single()] }))!;
      expect(push.question).toBeNull();
      expect(push.actions).toBeUndefined();
    }
  });

  test("time_sensitive follows the thread holding up work; the badge is passed through", () => {
    expect(inboxPushPlaintext(input({ new_thread: true, holds_up: true, badge: 4 }))).toMatchObject({ time_sensitive: true, badge: 4 });
    expect(inboxPushPlaintext(input({ new_thread: true, badge: 0 }))).toMatchObject({ time_sensitive: false, badge: 0 });
  });
});

describe("the size ladder as data", () => {
  test("labels, then context, then question and actions, then ids only; a rung that changes nothing is skipped", () => {
    const full = inboxPushPlaintext(input({ questions: [single()], holds_up: true }))!;
    const rungs = inboxPushFallbacks(full);
    expect(rungs[0]!.actions).toEqual([{ id: "choice.1" }, { id: "choice.0" }]);
    expect(rungs[0]!.question?.context).toBe("Tests pass.");
    expect(rungs[1]!.question?.context).toBeNull();
    expect(rungs[2]!.question).toBeNull();
    expect("actions" in rungs[2]!).toBe(false);
    expect(rungs[3]).toEqual({ v: 1, type: "push", thread_id: "msg_t", message_id: "msg_m", kind: "question", badge: 1, time_sensitive: true });
    expect(rungs).toHaveLength(4);

    expect(inboxPushFallbacks(inboxPushPlaintext(input({ questions: [single({ context: null })] }))!)).toHaveLength(3);
    expect(inboxPushFallbacks(inboxPushPlaintext(input({ new_thread: true }))!)).toEqual([{ v: 1, type: "push", thread_id: "msg_t", message_id: "msg_m", kind: "new_thread", badge: 1, time_sensitive: false }]);
  });

  test("fits measures the APNs body in bytes, not characters", () => {
    const room = 4096 - apnsBody("").length;
    expect(inboxPushFits("A".repeat(room))).toBe(true);
    expect(inboxPushFits("A".repeat(room + 1))).toBe(false);
    expect(inboxPushFits("é".repeat(Math.ceil(room / 2) + 1))).toBe(false);
  });
});

describe("padding", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  test("the sealed text is a whole step of 512 bytes, or the largest that fits; the words' length does not show; it reads back as the summary plus spaces", async () => {
    const key = Buffer.alloc(32, 3).toString("base64url");
    const short = inboxPushPlaintext(input({ questions: [single()], subject: "A" }))!;
    const longer = inboxPushPlaintext(input({ questions: [single()], subject: "A much longer subject, still in the same step" }))!;
    const [a, b] = [inboxPushSealText(short)!, inboxPushSealText(longer)!];
    expect(bytes(a)).toBe(INBOX_PUSH_PAD_STEP);
    expect(bytes(b)).toBe(bytes(a));
    expect((await encryptWithKey(a, key)).length).toBe((await encryptWithKey(b, key)).length);
    const { pad, ...read } = JSON.parse(a);
    expect(pad).toMatch(/^ +$/);
    expect(read).toEqual(short);

    // Past the last whole step, the text is exactly the largest that fits, and its envelope fits; one byte more cannot.
    const big = inboxPushPlaintext(input({ new_thread: true, subject: "S".repeat(INBOX_PUSH_TEXT_MAX - 400) }))!;
    const bigText = inboxPushSealText(big)!;
    expect(bytes(bigText)).toBe(INBOX_PUSH_TEXT_MAX);
    expect(inboxPushFits(await encryptWithKey(bigText, key))).toBe(true);
    expect(inboxPushFits(await encryptWithKey(`${bigText} `, key))).toBe(false);
    expect(inboxPushSealText({ ...big, subject: "S".repeat(INBOX_PUSH_TEXT_MAX) })).toBeNull();
  });

  test("a pad already on the summary is replaced, never grown", () => {
    const plain = inboxPushPlaintext(input({ new_thread: true }))!;
    expect(inboxPushSealText({ ...plain, pad: " ".repeat(3000) })).toBe(inboxPushSealText(plain));
  });
});

test("the kinds only an app that registered through relay 1.1 is sent: a new thread, a failed turn, a run ended; never a question, a permission prompt, a review or a withdrawal", () => {
  expect([...INBOX_PUSH_KINDS_FOR_NEW_APPS].sort()).toEqual(["new_thread", "run_ended", "turn_error"]);
});

test("the collapse id is HMAC-SHA256 of the thread id under the collapse key, in hex", async () => {
  const collapseKey = Buffer.alloc(32, 5).toString("base64url");
  for (const thread of ["msg_01K70000000000000000000010", "msg_x"]) {
    expect(await inboxPushCollapseId(collapseKey, thread)).toBe(createHmac("sha256", Buffer.alloc(32, 5)).update(thread).digest("hex"));
  }
  expect(await inboxPushCollapseId(collapseKey, "msg_a")).not.toBe(await inboxPushCollapseId(Buffer.alloc(32, 6).toString("base64url"), "msg_a"));
});

test("the vectors file is what the push rules give for its inputs; each envelope opens to its plaintext and fits; each collapse id is right", async () => {
  const file = JSON.parse(readFileSync(new URL("./fixtures/inbox-relay-push-v2-vectors.json", import.meta.url), "utf8")) as {
    pairing_secret: string;
    device_id: string;
    key: string;
    collapse_key: string;
    pushes: { name: string; sealed_bytes: number; plaintext: unknown; collapse_id: string; envelope: string }[];
  };
  const keys = await deriveRelayKeys(INBOX_PUSH_VECTOR_PAIRING.pairing_secret, INBOX_PUSH_VECTOR_PAIRING.device_id);
  expect([file.pairing_secret, file.device_id, file.key, file.collapse_key]).toEqual([INBOX_PUSH_VECTOR_PAIRING.pairing_secret, INBOX_PUSH_VECTOR_PAIRING.device_id, keys.key, keys.collapseKey]);
  expect(file.pushes.map(({ name, sealed_bytes, plaintext }) => ({ name, sealed_bytes, plaintext }))).toEqual(inboxPushVectorPlaintexts());
  for (const push of file.pushes) {
    const text = await decryptWithKey(push.envelope, keys.key);
    expect(JSON.parse(text)).toEqual(push.plaintext);
    expect(new TextEncoder().encode(text).length).toBe(push.sealed_bytes);
    expect(inboxPushFits(push.envelope)).toBe(true);
    expect(push.collapse_id).toBe(await inboxPushCollapseId(keys.collapseKey, (push.plaintext as { thread_id: string }).thread_id));
  }
  expect([...new Set(file.pushes.map((p) => (p.plaintext as { kind: string }).kind))].sort()).toEqual(["new_thread", "permission", "question", "replaced", "review", "turn_error"]);
});
