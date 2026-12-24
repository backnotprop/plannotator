/**
 * The MCP `inbox_help` tool (inbox-mcp-help.ts) gives an agent that reaches the Inbox over MCP alone the guide
 * `plannotator inbox --help` prints, from the function the CLI prints from (apps/hook/server/inbox-help-text.ts). What
 * regresses: the tool's text drifting from the CLI's (a copy, a cut, the settings read once at start), the guide sent
 * twice (as text and again as structured content), a cloud agent or a linked computer's call getting this computer's
 * paths, and the tool growing the `plannotator_inbox` agent tool, whose hosts have a shell. No Inbox runs: the MCP
 * server is built in process and called through its own handler.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { inboxAgentTool, parseInboxToolList } from "@plannotator/shared/inbox/connection";
import { formatInboxHelp } from "../../apps/hook/server/inbox-help";
import { INBOX_HELP_TOPICS } from "../../apps/hook/server/inbox-help-before-after";
import { INBOX_HELP_TOPIC_NAMES, inboxHelpText } from "../../apps/hook/server/inbox-help-text";

const COMMAND = ["/opt/example bin/plannotator"];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
let dataDir = "";
let agentEnvironment = createAgentEnvironmentFor({ platform: "linux", homeDir: "/nonexistent", env: { PATH: "" } });

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-help-tool-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  // A scratch home for the guide's note section: it says where each agent's instructions file is, never the real home's.
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  agentEnvironment = createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: "" } });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});

afterEach(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

/** What `plannotator inbox` hands the Inbox (inbox-command.ts), with the scratch home. */
const help = (): NonNullable<InboxMcpContext["help"]> => ({ text: (topic) => inboxHelpText(COMMAND, topic, { quiet: true, agentEnvironment }), topics: INBOX_HELP_TOPIC_NAMES });

type Rpc = { result?: { tools?: { name: string }[]; content?: { text: string }[]; structuredContent?: unknown; isError?: boolean }; error?: unknown };

async function rpc(context: Partial<InboxMcpContext>, method: string, params: Record<string, unknown>): Promise<Rpc> {
  const handler = createMcpHandler(() => createInboxMcpServer(context as InboxMcpContext), { legacy: "stateless" });
  const response = await handler.fetch(
    new Request("http://127.0.0.1/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
  );
  const text = await response.text();
  const data = text.split("\n").find((line) => line.startsWith("data:"));
  return JSON.parse(data ? data.slice(5) : text) as Rpc;
}

const names = async (context: Partial<InboxMcpContext>) => ((await rpc(context, "tools/list", {})).result?.tools ?? []).map((tool) => tool.name);

test("inbox_help answers the guide `plannotator inbox --help` prints, whole and as text alone, with the settings of the moment", async () => {
  const off = await rpc({ help: help() }, "tools/call", { name: "inbox_help", arguments: {} });
  expect(off.result?.isError).toBeFalsy();
  expect(off.result?.content).toHaveLength(1);
  expect(off.result?.content?.[0]?.text).toBe(formatInboxHelp({ command: COMMAND, dataDir, agentEnvironment, ranking: true }));
  // The guide once: no structured copy of it beside the text.
  expect(off.result?.structuredContent).toBeUndefined();
  // The Checklist's steps are every agent's (on for everybody, 2026-12-04): in the guide by default.
  expect(off.result?.content?.[0]?.text).toMatch(/^### steps$/m);
  expect(off.result?.content?.[0]?.text).not.toMatch(/^### card$/m);

  // The person turns the Board on while the Inbox runs: the next call's guide has it, as the CLI's would.
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxBoard: true }));
  const on = await rpc({ help: help() }, "tools/call", { name: "inbox_help", arguments: {} });
  expect(on.result?.content?.[0]?.text).toBe(formatInboxHelp({ command: COMMAND, dataDir, agentEnvironment, board: true, ranking: true }));
  expect(on.result?.content?.[0]?.text).toMatch(/^### card$/m);

  // The person hides the Checklist in the window: the guide keeps steps.
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxSteps: false }));
  const hidden = await rpc({ help: help() }, "tools/call", { name: "inbox_help", arguments: {} });
  expect(hidden.result?.content?.[0]?.text).toBe(off.result?.content?.[0]?.text);
});

test("a topic answers what `plannotator inbox --help <topic>` prints; a topic there is none of is refused", async () => {
  expect(INBOX_HELP_TOPIC_NAMES.length).toBeGreaterThan(0);
  for (const topic of INBOX_HELP_TOPIC_NAMES) {
    const answer = await rpc({ help: help() }, "tools/call", { name: "inbox_help", arguments: { topic } });
    expect(answer.result?.content?.[0]?.text).toBe(INBOX_HELP_TOPICS[topic]!);
  }
  const unknown = await rpc({ help: help() }, "tools/call", { name: "inbox_help", arguments: { topic: "no-such-topic" } });
  expect(unknown.error !== undefined || unknown.result?.isError === true).toBe(true);
});

test("listed for an agent on this computer; not through the cloud agents' door or a linked computer's send, nor without the guide", async () => {
  expect(await names({ help: help() })).toContain("inbox_help");
  expect(await names({ help: help(), cloudAgent: { homeRoot: "/agents" } } as Partial<InboxMcpContext>)).not.toContain("inbox_help");
  expect(await names({})).not.toContain("inbox_help");
});

test("`plannotator inbox` hands its Inbox the guide, and the Inbox hands it to the MCP server", () => {
  // Dropped, the tool would vanish while the server instructions still point agents to it. Checked in the source:
  // the one real caller runs a whole Inbox, which this file never does.
  const command = readFileSync(join(import.meta.dir, "../../apps/hook/server/inbox-command.ts"), "utf8");
  expect(command).toMatch(/\n\s+inboxHelp: \{ text: \(topic\) => inboxHelpText\(selfCommand\(\), topic, \{ quiet: true \}\), topics: INBOX_HELP_TOPIC_NAMES \},\n/);
  expect(readFileSync(join(import.meta.dir, "inbox.ts"), "utf8")).toMatch(/\n\s+help: options\.inboxHelp,\n/);
});

test("the plannotator_inbox agent tool does not carry it: not an action, and its description does not grow", async () => {
  const listed = await rpc({ help: help() }, "tools/list", {});
  const without = await rpc({}, "tools/list", {});
  const tool = inboxAgentTool(parseInboxToolList(listed.result))!;
  const action = (tool.inputSchema.properties as Record<string, { enum?: string[] }>).action!;
  expect(action.enum).not.toContain("inbox_help");
  expect(JSON.stringify(tool)).toBe(JSON.stringify(inboxAgentTool(parseInboxToolList(without.result))));
});
