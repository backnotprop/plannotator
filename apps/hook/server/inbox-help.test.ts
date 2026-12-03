/**
 * `plannotator inbox --help`, the agent guide (inbox-help.ts). What can drift
 * is checked against its source, never against a copy of the prose:
 *
 *   - every tool a real Inbox registers has its section, and every argument
 *     the guide names is in that tool's served input schema;
 *   - the question syntax is QUESTION_AUTHORING_GUIDE, byte for byte;
 *   - every harness of the window's "Connect an agent" is listed, with the
 *     setup command or file harnessPanel gives it for this binary;
 *   - every flag and subcommand the inbox parser accepts is in it;
 *   - the CLI as a process prints it on stdout, exits 0, and starts nothing.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { QUESTION_AUTHORING_GUIDE } from "@plannotator/core/question-block";
import { HARNESSES, harnessPanel, shellLine } from "@plannotator/inbox/harnesses";
import { parseInboxQuestionBlocks, parseInboxSupersedeRef } from "@plannotator/core/inbox-questions";
import { startInboxServer } from "@plannotator/server/inbox";
import { INBOX_FILLED_ARGUMENTS, INBOX_STEPS_LEAD } from "@plannotator/shared/inbox/connection";
import { formatTopLevelHelp } from "./cli";
import { INBOX_AGENT_LABELS, inboxAttachmentKind, inboxAttachmentNameRefusal } from "@plannotator/core/inbox-types";
import { INBOX_TOOL_HOSTS } from "@plannotator/shared/config";
import { INBOX_SERVED_TOOLS } from "@plannotator/server/inbox-mcp";
import { formatInboxHelp, INBOX_HELP_CODE_EXAMPLES, INBOX_HELP_MCP_URL, INBOX_QUESTION_EXAMPLE, INBOX_REPLACES_EXAMPLE, TOOL_GUIDE } from "./inbox-help";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { createAgentEnvironmentFor } from "@plannotator/server/inbox-agents";

const entry = resolve(import.meta.dir, "index.ts");
const COMMAND = ["/opt/example bin/plannotator"];
const DATA_DIR = "/home/someone/.plannotator";
/** A scratch home for the note section's paths: the guide reads where each agent's file is, never the real home. */
const NOTE_HOME = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-help-home-")));
mkdirSync(join(NOTE_HOME, ".codex"), { recursive: true });
writeFileSync(join(NOTE_HOME, ".codex", "AGENTS.md"), "Mine.\n");
const help = formatInboxHelp({
  command: COMMAND,
  dataDir: DATA_DIR,
  platform: "linux",
  agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: NOTE_HOME, env: { HOME: NOTE_HOME, PATH: "" } }),
  board: true,
});
/** The same guide with the Board off (the default): nothing of cards. */
const helpBoardOff = formatInboxHelp({
  command: COMMAND,
  dataDir: DATA_DIR,
  platform: "linux",
  agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: NOTE_HOME, env: { HOME: NOTE_HOME, PATH: "" } }),
});

/** What a person without the Board must never read in a help: the card action, the CLI, the Board. */
function cardText(text: string): string[] {
  return [/^### card$/m, /plannotator card/, /\(card\)/, /\bBoard\b/].filter((pattern) => pattern.test(text)).map(String);
}

let root = "";
let trapBin = "";
let stubs: string[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-help-")));
  // Nothing here may reach the real tailscale CLI: a trap fails loudly first on PATH.
  trapBin = join(root, "bin");
  mkdirSync(trapBin);
  writeFileSync(join(trapBin, "tailscale"), "#!/bin/sh\necho 'inbox-help.test: tailscale must not run' >&2\nexit 97\n");
  chmodSync(join(trapBin, "tailscale"), 0o755);
  // The CLI imports the built HTML; --help never reads it.
  stubs = stubHookDistHtml();
});

afterAll(() => {
  rmSync(NOTE_HOME, { recursive: true, force: true });
  removeStubbedHtml(stubs);
  rmSync(root, { recursive: true, force: true });
});

// Changing how the list's rows look (approval "inbox-rows-settings-page"): an agent asked in passing finds the command here.
test("the guide says how to change the person's rows: the command, set, and undo", () => {
  for (const words of ["plannotator inbox rows`", "plannotator inbox rows set <name>=<value>", "plannotator inbox rows undo"]) expect(help).toContain(words);
});

describe("the guide against what it describes", () => {
  test("every tool a real Inbox registers has a section, and every argument named is in its schema", async () => {
    const savedPath = process.env.PATH;
    const savedTailscale = process.env.PLANNOTATOR_INBOX_TAILSCALE;
    process.env.PATH = `${trapBin}:${savedPath ?? ""}`;
    delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
    const server = await startInboxServer({ dataDir: join(root, "served-data"), board: true });
    const client = new Client({ name: "inbox-help-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([...INBOX_SERVED_TOOLS].sort());
      // A tool held back (the Board's card action, INBOX_CARD_ACTION_ON) has no section until it ships.
      for (const name of Object.keys(TOOL_GUIDE)) if (!(INBOX_SERVED_TOOLS as readonly string[]).includes(name)) expect(help).not.toContain(`\n### ${name}\n`);
      for (const tool of tools) {
        expect(help).toContain(`\n### ${tool.name}\n`);
        const properties = Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
        const guide = TOOL_GUIDE[tool.name as keyof typeof TOOL_GUIDE];
        for (const arg of guide.args) {
          expect(properties, `${tool.name} has no argument ${arg}`).toContain(arg);
        }
        // And the reverse: every served argument is named, filled for the agent, or explained in the tool's lines.
        const text = guide.lines.join("\n");
        for (const property of properties) {
          const covered =
            guide.args.includes(property) ||
            (INBOX_FILLED_ARGUMENTS as readonly string[]).includes(property) ||
            text.includes(`\`${property}\``);
          expect(covered, `${tool.name}'s argument ${property} is not in the guide`).toBe(true);
        }
      }
    } finally {
      await client.close();
      server.stop();
      process.env.PATH = savedPath;
      if (savedTailscale === undefined) delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
      else process.env.PLANNOTATOR_INBOX_TAILSCALE = savedTailscale;
    }
  });

  test("every code file it names as attachable is one the Inbox takes, as kind code", () => {
    for (const name of INBOX_HELP_CODE_EXAMPLES) {
      expect(help).toContain(`\`${name}\``);
      expect(inboxAttachmentNameRefusal(`/repo/${name}`), name).toBeNull();
      expect(inboxAttachmentKind(`/repo/${name}`), name).toBe("code");
    }
  });

  test("carries the question authoring guide byte for byte", () => {
    expect(help).toContain(QUESTION_AUTHORING_GUIDE);
  });

  test("lists every harness, each with the setup harnessPanel gives this binary", () => {
    const ctx = { command: [...COMMAND, "inbox", "mcp"], mcpUrl: INBOX_HELP_MCP_URL, platform: "linux" as const };
    for (const harness of HARNESSES) {
      const line = help.split("\n").find((candidate) => candidate.startsWith(`- **${harness.label}**: `));
      expect(line, harness.label).toBeDefined();
      // A command artefact (or the "Another way" one when the panel leads with a link) appears whole.
      const panel = harnessPanel(harness.id, ctx);
      const command = panel.artefacts.find((artefact) => artefact.kind === "code") ?? panel.another?.body;
      if (command?.kind === "code" && !command.text.includes("\n")) expect(line).toContain(command.text);
    }
    // The stdio entry names this binary, quoted for a shell.
    expect(help).toContain(shellLine([...COMMAND, "inbox", "mcp"]));
  });

  test("lists where each agent's note would go on this computer, and how --notes adds it", () => {
    expect(help).toContain("`plannotator inbox --notes <ids>`");
    expect(help).toContain("- Codex (`codex`): `~/.codex/AGENTS.md`, adds a marked section.");
    expect(help).toContain("- Gemini CLI (`gemini`): `~/.gemini/GEMINI.md`, creates the file.");
    expect(help).toContain("- Claude Code (`claude-code`): `~/.claude/rules/plannotator-inbox.md`, creates the file.");
    expect(help).toMatch(/- OpenCode \(`opencode`\): none\. Creating this file would stop OpenCode 1/);
  });

  test("names every flag and subcommand the inbox parser accepts", () => {
    const parser = readFileSync(resolve(import.meta.dir, "inbox-command.ts"), "utf-8");
    const flags = [...parser.matchAll(/arg === "(--[a-z][a-z0-9-]*)"/g)].map((m) => m[1]!);
    const subcommands = [...parser.matchAll(/args\[0\] === "([a-z][a-z0-9-]*)"/g)].map((m) => m[1]!);
    expect(flags.length).toBeGreaterThan(0);
    for (const flag of flags) expect(help).toContain(`plannotator inbox ${flag}`);
    for (const sub of subcommands) expect(help).toContain(`plannotator inbox ${sub}`);
  });

  test("names the data dir it was given", () => {
    expect(help).toContain(`\`${join(DATA_DIR, "inbox")}\``);
    expect(help).toContain(`\`${join(DATA_DIR, "config.json")}\``);
  });

  test("its Inbox-only question example reads as Stopped and Holds up", () => {
    expect(help).toContain(`\`\`\`markdown\n${INBOX_QUESTION_EXAMPLE}\n\`\`\``);
    const [question, ...rest] = parseInboxQuestionBlocks(INBOX_QUESTION_EXAMPLE);
    expect(rest).toEqual([]);
    expect(question!.prompt).toBe("Which queue should failed webhook deliveries retry on?");
    expect(question!.stopped).toBe("the retry worker cannot start until this is settled");
    expect(question!.holds_up).toEqual(["webhook-retries", "delivery-dashboard"]);
    expect(question!.parsed.choices.map((choice) => choice.label)).toEqual(["The existing jobs queue", "A dedicated retries queue"]);
    // The example models the context rule: what the choice affects, plus a link to an attached file.
    expect(question!.parsed.context).toContain("[The load test](load-test.html)");
  });

  test("it states the bare-negative rule for Stopped: and Holds up:", () => {
    expect(help).toContain("A negative value (`no`, `none`, `n/a`, a dash) means no stop, so never write `Stopped: no`.");
    expect(help).toContain("An entry that is only `none` (or another negative word) holds nothing up.");
  });

  test("its replacing example reads as a question with a Replaces: id, never as its prompt", () => {
    expect(help).toContain(`\`\`\`markdown\n${INBOX_REPLACES_EXAMPLE}\n\`\`\``);
    const [question, ...rest] = parseInboxQuestionBlocks(INBOX_REPLACES_EXAMPLE);
    expect(rest).toEqual([]);
    expect(question!.prompt).toBe("How many times should the jobs queue retry a webhook before it gives up?");
    expect(question!.replaces).toHaveLength(1);
    expect(parseInboxSupersedeRef(question!.replaces[0])).not.toBeNull();
    expect(question!.parsed.context ?? "").not.toContain("Replaces");
  });

  // What regresses: a person who never turned the Board on reads about cards in a help.
  test("with the Board off, neither help says anything of cards; on, both do", () => {
    expect(cardText(helpBoardOff)).toEqual([]);
    expect(cardText(formatTopLevelHelp())).toEqual([]);
    expect(cardText(formatTopLevelHelp({ board: false }))).toEqual([]);
    // The check bites: on, both name it.
    expect(help).toContain("\n### card\n");
    expect(cardText(help).length).toBeGreaterThan(0);
    // Clearing initiatives out is in `plannotator card --help` and the nudge, not here (the owner: no bloat).
    expect(help).not.toMatch(/work is done, delete|\bdelete it \(/);
    expect(formatTopLevelHelp({ board: true })).toContain("plannotator card ");
  });

  // What regresses: an agent whose person never turned thread steps on reads about them in the guide
  // (approval "inbox-thread-steps": off adds zero words), or, on, a guide that names a field the Inbox does not take.
  test("with thread steps off the guide says nothing of them; on, it covers the steps tool and send_message's field as served", async () => {
    const word = /(?<![A-Za-z_])steps(?![A-Za-z_])/gi;
    const hits = (text: string) => [...text.matchAll(word)].map((m) => text.slice(Math.max(0, m.index! - 40), m.index! + 20));
    expect(hits(help)).toEqual([]);
    expect(hits(helpBoardOff)).toEqual([]);
    const helpSteps = formatInboxHelp({ command: COMMAND, dataDir: DATA_DIR, platform: "linux", steps: true });
    expect(helpSteps).toContain("\n### steps\n");
    expect(helpSteps).toContain(`steps: ${INBOX_STEPS_LEAD}`);
    expect(helpSteps).toContain("plannotator inbox steps [--session <id>] <thread> --json '<list>'");
    const savedData = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = join(root, "served-steps-data");
    const server = await startInboxServer({ dataDir: join(root, "served-steps-data"), steps: true, phones: false });
    const client = new Client({ name: "inbox-help-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
      const { tools } = await client.listTools();
      for (const name of ["steps", "send_message"]) {
        const properties = Object.keys((tools.find((tool) => tool.name === name)!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
        expect(properties).toContain("steps");
        const section = helpSteps.slice(helpSteps.indexOf(`\n### ${name}\n`), helpSteps.indexOf("\n### ", helpSteps.indexOf(`\n### ${name}\n`) + 5));
        for (const property of properties) {
          const covered = (INBOX_FILLED_ARGUMENTS as readonly string[]).includes(property) || section.includes(`\`${property}\``);
          expect(covered, `${name}'s argument ${property} is not in the guide`).toBe(true);
        }
      }
    } finally {
      await client.close();
      server.stop();
      if (savedData === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = savedData;
    }
  });

  // What regresses: a guide that names send_message's comment_replies while the Inbox does not take it (the switch
  // off), or, on, a send_message argument the guide leaves out.
  test("with kept comments off the guide names no comment_replies; on, it covers send_message's field as served", async () => {
    expect(help).not.toContain("comment_replies");
    const helpComments = formatInboxHelp({ command: COMMAND, dataDir: DATA_DIR, platform: "linux", comments: true });
    const savedData = process.env.PLANNOTATOR_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = join(root, "served-comments-data");
    const server = await startInboxServer({ dataDir: join(root, "served-comments-data"), persistentComments: true, phones: false });
    const client = new Client({ name: "inbox-help-test", version: "1.0.0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
      const { tools } = await client.listTools();
      const properties = Object.keys((tools.find((tool) => tool.name === "send_message")!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      expect(properties).toContain("comment_replies");
      const start = helpComments.indexOf("\n### send_message\n");
      const section = helpComments.slice(start, helpComments.indexOf("\n### ", start + 5));
      for (const property of properties) {
        const covered = (INBOX_FILLED_ARGUMENTS as readonly string[]).includes(property) || section.includes(`\`${property}\``);
        expect(covered, `send_message's argument ${property} is not in the guide`).toBe(true);
      }
      // The served schema takes replies alone, with no body: the guide no longer calls the body always required.
      const required = (tools.find((tool) => tool.name === "send_message")!.inputSchema as { required?: string[] }).required ?? [];
      expect(required).not.toContain("body");
      expect(section).not.toContain("`body` is required;");
      expect(help).toContain("`body` is required;");
    } finally {
      await client.close();
      server.stop();
      if (savedData === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
      else process.env.PLANNOTATOR_DATA_DIR = savedData;
    }
  });

  // Deliberate: the top-level help is where an agent learns this guide exists.
  test("the top-level help points agents at it", () => {
    expect(formatTopLevelHelp()).toContain("plannotator inbox --help");
  });
});

describe("plannotator inbox --help as a process", () => {
  test("prints the guide on stdout, exits 0, and starts no Inbox", async () => {
    const dataDir = join(root, "cli-data");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    for (const argv of [["inbox", "--help"], ["inbox", "mcp", "--help"]]) {
      const proc = Bun.spawn([process.execPath, entry, ...argv], {
        cwd: root,
        env: { PATH: `${trapBin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, TMPDIR: tmpdir(), PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_DATA_DIR: dataDir },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(code, stderr).toBe(0);
      expect(stderr).toBe("");
      expect(stdout).toContain(QUESTION_AUTHORING_GUIDE);
      expect(stdout).toContain("\n### send_message\n");
      // The stdio entry it names is this CLI: bun plus the entry script, from source.
      expect(stdout).toContain(`${shellLine([entry])} inbox mcp`);
      expect(stdout).toContain(`\`${join(dataDir, "inbox")}\``);
    }
    expect(existsSync(join(dataDir, "inbox"))).toBe(false);
  }, 30_000);

  test("reads the Board switch from config.json: off, no card text in either help; on, both", async () => {
    const dataDir = join(root, "cli-board-data");
    const home = join(root, "home-board");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(home, { recursive: true });
    const run = async (argv: string[]) => {
      const proc = Bun.spawn([process.execPath, entry, ...argv], {
        cwd: root,
        env: { PATH: `${trapBin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, TMPDIR: tmpdir(), PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_DATA_DIR: dataDir },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(code, stderr).toBe(0);
      return stdout;
    };
    // No config.json at all: off.
    for (const argv of [["--help"], ["inbox", "--help"]]) expect(cardText(await run(argv))).toEqual([]);
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxBoard: false }));
    for (const argv of [["--help"], ["inbox", "--help"]]) expect(cardText(await run(argv))).toEqual([]);
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxBoard: true }));
    expect(await run(["--help"])).toContain("plannotator card ");
    expect(await run(["inbox", "--help"])).toContain("\n### card\n");
    expect(existsSync(join(dataDir, "inbox"))).toBe(false);
  }, 60_000);
});

// Each host with Plannotator's own inbox tool must be in the guide an agent reads from every wake
// ("help: plannotator inbox --help"): how to turn the tool on, and that replies arrive by themselves.
describe("the guide covers every host with Plannotator's inbox tool", () => {
  const section = (title: string) => help.split(`## ${title}`)[1]!.split("\n## ")[0]!;

  test("Connecting yourself gives each one its own inboxTool key, and the wake line names each one", () => {
    const connecting = section("Connecting yourself");
    const wakeLine = help.split("\n").find((line) => line.includes("the person's reply arrives in your session by itself as a new message"))!;
    for (const host of INBOX_TOOL_HOSTS) {
      const label = INBOX_AGENT_LABELS[host as keyof typeof INBOX_AGENT_LABELS];
      expect(connecting).toContain(label === "OpenCode" ? "**OpenCode**" : `**${label}**`);
      if (host !== "claude-code") expect(connecting).toContain(host === "opencode" ? '`"opencode"`' : `"${host}": true`);
      expect(wakeLine).toContain(label);
    }
  });
});
