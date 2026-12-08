/**
 * The writing style in the agent tool (it replaced Bro mode): `inboxAgentTool` replaces the running Inbox's long
 * `body` text with its own short words, so the person's text has to survive that, whatever it says.
 *
 * What regresses: off changing a byte of what an agent reads; on, the text missing from the `body` field, said twice,
 * or reaching any other field or the tool's description (which is near its limit); custom text lost because only the
 * default sentence is recognised; an older Inbox's Bro line no longer recognised; a stopped Inbox's remembered list
 * giving a text after the person changed or cleared it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverInboxTools } from "./agent-link";
import {
  INBOX_AGENT_FIELD_DESCRIPTIONS,
  INBOX_BRO_LINE,
  INBOX_WRITING_STYLE_META_KEY,
  inboxAgentTool,
  inboxBodyWithStyle,
  parseInboxToolList,
  type InboxToolInfo,
} from "./connection";

const SERVED_BODY = "The message, markdown. The Inbox's own long words for a raw MCP client.";
const CUSTOM = "Answer in two sentences, then the details. Say $& and $1 as written.";

function tools(body: string, style?: string): InboxToolInfo[] {
  return [
    {
      name: "send_message",
      description: "Message the person.",
      inputSchema: { type: "object", properties: { body: { type: "string", description: body }, thread: { type: "string", description: "A thread name." } } },
      ...(style === undefined ? {} : { _meta: { [INBOX_WRITING_STYLE_META_KEY]: style } }),
    },
    { name: "read_thread", description: "Read a thread.", inputSchema: { type: "object", properties: { thread_id: { type: "string", description: "A thread id." } } } },
  ];
}

/** As a host gets them: through `tools/list`'s parse. */
const listed = (body: string, style?: string) => parseInboxToolList({ tools: tools(body, style) });
const agentTool = (list: InboxToolInfo[]) => inboxAgentTool(list)!;
const bodyOf = (tool: ReturnType<typeof agentTool>) => (tool.inputSchema.properties as Record<string, { description: string }>).body!.description;

describe("the agent tool's body field", () => {
  const off = agentTool(listed(SERVED_BODY));

  test("off: the agent tool's own words, unchanged, and no style anywhere", () => {
    expect(bodyOf(off)).toBe(`(send_message) ${INBOX_AGENT_FIELD_DESCRIPTIONS.send_message!.body!.trim()}`);
    expect(JSON.stringify(off)).not.toContain("jargon");
  });

  for (const [name, style] of [
    ["the default sentence", INBOX_BRO_LINE],
    ["the person's own text", CUSTOM],
  ] as const) {
    test(`${name}: once, right after the field's first words, and everything else as it was off`, () => {
      const on = agentTool(listed(inboxBodyWithStyle(SERVED_BODY, style), style));
      expect(bodyOf(on).startsWith(`(send_message) The message, markdown. ${style} `)).toBe(true);
      expect(bodyOf(on).split(style).length - 1).toBe(1);
      expect(bodyOf(on).replace(`${style} `, "")).toBe(bodyOf(off));
      expect(on.description).toBe(off.description);
      const { body: _onBody, ...onRest } = on.inputSchema.properties as Record<string, unknown>;
      const { body: _offBody, ...offRest } = off.inputSchema.properties as Record<string, unknown>;
      expect(onRest).toEqual(offRest);
      expect(JSON.stringify(on)).not.toContain(INBOX_WRITING_STYLE_META_KEY);
    });
  }

  test("an older Inbox's Bro mode (the sentence, no `_meta`): still carried", () => {
    expect(bodyOf(agentTool(listed(inboxBodyWithStyle(SERVED_BODY, INBOX_BRO_LINE))))).toContain(INBOX_BRO_LINE);
  });

  test("a `_meta` naming text the body does not carry adds nothing", () => {
    expect(bodyOf(agentTool(listed(SERVED_BODY, CUSTOM)))).toBe(bodyOf(off));
  });

  test("an empty style leaves a description as it is", () => {
    expect(inboxBodyWithStyle(SERVED_BODY, "")).toBe(SERVED_BODY);
  });
});

describe("a remembered tool list (the Inbox stopped)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A data dir whose registry names a closed port, and the list a running Inbox left behind. */
  function stopped(list: InboxToolInfo[]): string {
    const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-style-remembered-")));
    dirs.push(dataDir);
    mkdirSync(join(dataDir, "inbox"));
    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ v: 1, pid: 1, port: 1, token: "x".repeat(32), serverSession: "s", url: "http://127.0.0.1:1/" }));
    writeFileSync(join(dataDir, "inbox", "connection-tools.json"), JSON.stringify({ tools: list }));
    return dataDir;
  }

  test("kept from an Inbox with the default sentence (an older Inbox's Bro mode too): the off words, byte for byte", async () => {
    expect(await discoverInboxTools(stopped(tools(inboxBodyWithStyle(SERVED_BODY, INBOX_BRO_LINE), INBOX_BRO_LINE)))).toEqual(tools(SERVED_BODY));
    expect(await discoverInboxTools(stopped(tools(inboxBodyWithStyle(SERVED_BODY, INBOX_BRO_LINE))))).toEqual(tools(SERVED_BODY));
  });

  test("kept with the person's own text: the off words, byte for byte", async () => {
    expect(await discoverInboxTools(stopped(tools(inboxBodyWithStyle(SERVED_BODY, CUSTOM), CUSTOM)))).toEqual(tools(SERVED_BODY));
  });

  test("kept with it off: unchanged", async () => {
    expect(await discoverInboxTools(stopped(tools(SERVED_BODY)))).toEqual(tools(SERVED_BODY));
  });
});
