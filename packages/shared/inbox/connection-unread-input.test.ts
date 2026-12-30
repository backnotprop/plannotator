/**
 * A plannotator_inbox call whose input never arrived as fields (an agent's
 * call with broken JSON quoting: the host hands it over empty, as one
 * leftover field, or with the rest of the call inside a value).
 *
 * What regresses if this fails: the agent is told "action must be one of …"
 * for a call it sent with a right action, looks for the wrong problem and
 * sends the same broken call again (a session did, four times); or a
 * readable call with a missing or wrong action stops getting the action list.
 */
import { expect, test } from "bun:test";
import { inboxResultWithNote, inboxToolCall, INBOX_UNPARSED_INPUT_KEY, type InboxToolInfo } from "./connection";

const tools: InboxToolInfo[] = [
  {
    name: "send_message",
    description: "Post a message.",
    inputSchema: {
      type: "object",
      properties: { body: { type: "string" }, thread: { type: "string" }, reply_to: { type: "string" }, supersedes: { type: "array", items: { type: "string" } }, project_path: { type: "string" } },
    },
  },
  { name: "read_thread", description: "Read.", inputSchema: { type: "object", properties: { thread_id: { type: "string" } } } },
];
const filled = { project_path: "/work/notes", agent_session: "ses_1", agent_host: "claude-code", agent_name: "Claude Code" };
const readTools: InboxToolInfo[] = [{ name: "read_thread", description: "Read.", inputSchema: { type: "object", properties: { thread_id: { type: "string" }, message_id: { type: "string" } } } }];
const errorOf = (input: unknown, among: InboxToolInfo[] = tools) => {
  const call = inboxToolCall(input, among, filled);
  return "error" in call ? call.error : null;
};
const UNREAD = "its input could not be read as fields";

test("input that never arrived as fields says to check the quoting, with a call that reads, not that the action is wrong", () => {
  const broken = [
    {},
    // One leftover field holding the raw call.
    { INVALID_JSON: '{"action": "send_message", "body": "Which one?", "supersedes": [msg_01/q-1]}' },
    // Only fields no Inbox tool takes.
    { input: "send_message", text: "hi" },
    // No action, and the rest of the call ran into a value.
    { body: 'Which one?", "supersedes": [msg_01/q-1' },
    // The action ran into the rest of the call.
    { action: 'send_message", "body": "Which one?' },
    "send_message",
    null,
    ["send_message"],
  ];
  for (const input of broken) {
    const error = errorOf(input)!;
    expect(error).toContain(UNREAD);
    expect(error).toContain("nothing was sent");
    expect(error).toContain('"supersedes": ["msg_…/q-…"]');
    expect(error).toContain("action is one of send_message, read_thread");
    expect(error).not.toContain("action must be one of");
  }
  // It says what did arrive.
  expect(errorOf({})).toContain("(it arrived empty)");
  expect(errorOf({ INVALID_JSON: "x" })).toContain('(it arrived as "INVALID_JSON")');
});

test("a readable call with no action, or a wrong one, still gets the action list", () => {
  for (const input of [{ body: "Which one?" }, { action: "sendmessage", body: "Which one?" }, { action: "", body: "x" }, { action: 7, body: "x" }]) {
    const error = errorOf(input)!;
    expect(error).toContain("action must be one of send_message, read_thread");
    expect(error).not.toContain(UNREAD);
  }
});

test("read_thread's id reads as message_id, only when neither thread_id nor message_id is given", () => {
  expect(inboxToolCall({ action: "read_thread", id: "msg_01" }, readTools, filled)).toEqual({ name: "read_thread", arguments: { message_id: "msg_01" } });
  expect(errorOf({ action: "read_thread", id: "msg_01", thread_id: "msg_02" }, readTools)).toContain('read_thread takes no "id"');
  expect(errorOf({ action: "read_thread", id: "" }, readTools)).toContain('read_thread takes no "id"');
  expect(errorOf({ action: "read_thread", id: 3 }, readTools)).toContain('read_thread takes no "id"');
  expect(errorOf({ action: "send_message", id: "msg_01", body: "x" })).toContain('send_message takes no "id"');
});

test("a thread action's id reads as thread_id (the same id twice is one); a routine's or card's id stays its own", () => {
  const schema = (properties: string[]) => ({ type: "object", properties: Object.fromEntries(properties.map((name) => [name, { type: "string" }])) });
  const among: InboxToolInfo[] = [
    ...["steps", "snooze_thread", "rename_thread", "thread_pulls"].map((name) => ({ name, description: name, inputSchema: schema(["thread_id", "until"]) })),
    { name: "read_thread", description: "Read.", inputSchema: schema(["thread_id", "message_id"]) },
    { name: "routine", description: "Routines.", inputSchema: schema(["op", "id", "thread_id"]) },
    { name: "card", description: "Cards.", inputSchema: schema(["op", "card_id", "thread_id"]) },
  ];
  for (const action of ["steps", "snooze_thread", "rename_thread", "thread_pulls"]) {
    expect(inboxToolCall({ action, id: "msg_01", until: "x" }, among, filled)).toEqual({ name: action, arguments: { thread_id: "msg_01", until: "x" } });
    expect(inboxToolCall({ action, id: "msg_01", thread_id: "msg_01" }, among, filled)).toEqual({ name: action, arguments: { thread_id: "msg_01" } });
    expect(errorOf({ action, id: "msg_01", thread_id: "msg_02" }, among)).toContain(`${action} takes no "id"`);
  }
  expect(inboxToolCall({ action: "read_thread", id: "msg_01", message_id: "msg_03" }, among, filled)).toEqual({ name: "read_thread", arguments: { thread_id: "msg_01", message_id: "msg_03" } });
  expect(inboxToolCall({ action: "routine", op: "get", id: "sch_01", thread_id: "msg_02" }, among, filled)).toEqual({ name: "routine", arguments: { op: "get", id: "sch_01", thread_id: "msg_02" } });
  expect(errorOf({ action: "card", op: "get", id: "crd_01" }, among)).toContain('card takes no "id"');
});

test("a call with an action goes through unchanged, JSON in its body included", () => {
  const body = 'The config reads {"retry": 3}; which value, "a", "b"?';
  expect(inboxToolCall({ action: "send_message", body, supersedes: ["msg_01/q-1"] }, tools, filled)).toEqual({
    name: "send_message",
    arguments: { body, supersedes: ["msg_01/q-1"], project_path: "/work/notes" },
  });
});

// Claude Code's wrapper for a call whose JSON it could not parse: the model's text, cut at 2,048, and its length.
const unparsed = (raw: string, len = raw.length) => ({ [INBOX_UNPARSED_INPUT_KEY]: { raw: raw.slice(0, 2048), len } });
const MSG = "msg_01M6WCD0P8Y4P59PRG9G0PA7VG";
const BODY = ":::question\\nWhich cache do we keep?\\n\\n- [ ] Disk\\n- [ ] Memory\\n\\nRecommended: Disk\\n:::";

test("a bare id the host could not parse is quoted, the call runs, and the result says what was read", () => {
  // The shape a session sent six times: a bare id, not a list.
  const raw = `{"action": "send_message", "reply_to": "${MSG}", "supersedes": ${MSG}/q-41d641f8, "body": "${BODY}"}`;
  expect(() => JSON.parse(raw)).toThrow();
  const call = inboxToolCall(unparsed(raw), tools, filled);
  expect(call).toEqual({
    name: "send_message",
    arguments: { reply_to: MSG, supersedes: [`${MSG}/q-41d641f8`], body: JSON.parse(`"${BODY}"`), project_path: "/work/notes" },
    note: `Your call's JSON had an unquoted value (supersedes); it was read as ["${MSG}/q-41d641f8"]. Quote every string value.`,
  });
  expect(inboxResultWithNote("Sent.", "note" in call ? call.note : undefined)).toBe(`Sent.\n\n${"note" in call ? call.note : ""}`);
  // Bare ids inside a list, and a bare action name.
  const list = inboxToolCall(unparsed(`{"action": send_message, "reply_to": "${MSG}", "supersedes": [${MSG}/q-41d641f8, ${MSG}], "body": "x"}`), tools, filled);
  expect("arguments" in list && list.arguments.supersedes).toEqual([`${MSG}/q-41d641f8`, MSG]);
  // A wrapper around text that reads runs as it is, with no note.
  expect(inboxToolCall(unparsed(`{"action": "read_thread", "thread_id": "${MSG}"}`), tools, filled)).toEqual({ name: "read_thread", arguments: { thread_id: MSG } });
});

test("anything else the host could not parse is refused at its spot, never with the action list", () => {
  const raw = `{"action": "send_message", "thread": sync-work, "body": "${BODY}"}`;
  const error = errorOf(unparsed(raw))!;
  expect(error).toContain(`nothing was sent: this call's JSON couldn't be read at character ${raw.indexOf("sync-work")}:`);
  expect(error).toContain('"thread": sync-work ← this value needs double quotes. Fix that spot and call again.');
  expect(error).not.toContain("action must be one of");
  // A quote inside the body that is not escaped: the spot after the string it closed.
  const quote = `{"action": "send_message", "body": "He said "ship it" today"}`;
  expect(errorOf(unparsed(quote))).toContain(`at character ${quote.indexOf("ship it")}:`);
  expect(errorOf(unparsed(quote))).toContain("a double quote inside body needs a backslash");
});

test("a call the host cut short says how long it was, how much arrived, and which field it broke in", () => {
  const long = `{"action": "send_message", "reply_to": "${MSG}", "body": "${"The cache keeps every page for a day. ".repeat(80)}\\"oops"}`;
  const error = errorOf(unparsed(long, long.length))!;
  expect(error).toContain(`this call was ${long.length} characters and only the first 2048 arrived readable; the JSON breaks inside body.`);
  expect(error).toContain("or send a shorter body and attach the rest as a file");
  // A real mistake before the cut is named at its spot instead.
  const early = `{"action": "send_message", "thread": sync-work, "body": "${"x".repeat(3000)}"}`;
  expect(errorOf(unparsed(early, early.length))).toContain(`at character ${early.indexOf("sync-work")}`);
});
