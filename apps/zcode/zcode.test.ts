/**
 * The ZCode plugin files ZCode reads. These guard the things that make the
 * plugin silently do nothing: a manifest without the commands, a hook with the
 * shell-only `command` type (ZCode's process hooks need args), an `async` flag
 * (ZCode ignores it), a missing Project ZCode cannot resolve, and a command
 * that does not pass the origin.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dir;
const readJson = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, any>;

interface HookHandler {
  type?: string;
  command?: string;
  args?: string[];
  timeoutMs?: number;
  async?: boolean;
}
interface HookGroup {
  matcher?: string;
  hooks: HookHandler[];
}

function hooksFile(): Record<string, HookGroup[]> {
  return readJson("hooks/hooks.json").hooks as Record<string, HookGroup[]>;
}

describe("ZCode plugin manifest", () => {
  test("names the plugin and points every component at a real path", () => {
    const manifest = readJson(".zcode-plugin/plugin.json");
    expect(manifest.name).toBe("plannotator");
    expect(typeof manifest.version).toBe("string");
    expect(manifest.description).toContain("ZCode");
    expect(manifest.commands).toBe("./commands");
    expect(manifest.skills).toBe("./skills");
    expect(manifest.mcpServers).toBe("./.mcp.json");
    for (const path of [manifest.commands, manifest.skills, manifest.mcpServers]) {
      expect(existsSync(join(root, path))).toBe(true);
    }
  });

  test("does not declare hooks: hooks/hooks.json is auto-discovered", () => {
    // Declaring the same file twice is what ZCode warns about and ignores.
    expect(readJson(".zcode-plugin/plugin.json").hooks).toBeUndefined();
  });
});

describe("ZCode plugin hooks", () => {
  test("registers exactly the four events the integration uses", () => {
    expect(Object.keys(hooksFile()).sort()).toEqual([
      "PermissionRequest",
      "PreToolUse",
      "SessionStart",
      "Stop",
    ]);
  });

  test("every handler is a process hook that passes the zcode origin", () => {
    for (const [event, groups] of Object.entries(hooksFile())) {
      expect(groups.length).toBeGreaterThan(0);
      for (const group of groups) {
        expect(group.hooks.length).toBeGreaterThan(0);
        for (const hook of group.hooks) {
          expect({ event, type: hook.type }).toEqual({ event, type: "process" });
          expect(hook.command).toBe("plannotator");
          expect(hook.args?.slice(0, 2)).toEqual(["--origin", "zcode"]);
          expect(hook.async).toBeUndefined();
          expect(hook.timeoutMs).toBeGreaterThan(0);
        }
      }
    }
  });

  test("the plan review waits far past ZCode's 60-second default", () => {
    const hook = hooksFile().PermissionRequest![0]!.hooks[0]!;
    expect(hook.timeoutMs).toBe(345600000);
    expect(hook.args).toEqual(["--origin", "zcode"]);
    expect(hooksFile().PermissionRequest![0]!.matcher).toBe("ExitPlanMode");
  });

  test("the planning context, compact reminder and Stop cache are wired", () => {
    expect(hooksFile().PreToolUse![0]!.matcher).toBe("EnterPlanMode");
    expect(hooksFile().PreToolUse![0]!.hooks[0]!.args).toEqual(["--origin", "zcode", "improve-context"]);
    expect(hooksFile().UserPromptSubmit).toBeUndefined();
    expect(hooksFile().SessionStart![0]!.matcher).toBe("compact");
    expect(hooksFile().SessionStart![0]!.hooks[0]!.args).toEqual(["--origin", "zcode", "zcode-session-start"]);
    expect(hooksFile().Stop![0]!.matcher).toBeUndefined();
    expect(hooksFile().Stop![0]!.hooks[0]!.args).toEqual(["--origin", "zcode", "zcode-stop-cache"]);
  });
});

describe("ZCode plugin MCP server", () => {
  test("declares the Inbox as a stdio server", () => {
    const server = readJson(".mcp.json").mcpServers["plannotator-inbox"];
    expect(server.type).toBe("stdio");
    expect(server.command).toBe("plannotator");
    expect(server.args).toEqual(["inbox", "mcp"]);
    expect(server.enabled).toBe(true);
  });
});

describe("ZCode plugin commands", () => {
  const commands = readdirSync(join(root, "commands")).filter((name) => name.endsWith(".md")).sort();

  test("covers review, annotate, last and the Inbox", () => {
    expect(commands).toEqual([
      "plannotator-annotate.md",
      "plannotator-inbox.md",
      "plannotator-last.md",
      "plannotator-review.md",
    ]);
  });

  for (const name of commands) {
    test(`${name}: frontmatter, managed marker and the origin flag`, () => {
      const text = readFileSync(join(root, "commands", name), "utf8");
      expect(text.startsWith("---\n")).toBe(true);
      const frontmatter = text.split("---")[1] ?? "";
      expect(frontmatter).toContain("description:");
      expect(text).toContain("plannotator-managed");
      if (name !== "plannotator-inbox.md") {
        expect(text).toContain("plannotator --origin zcode");
      }
      if (name !== "plannotator-inbox.md") {
        expect(text).toContain("closing the session is not approval");
        expect(text).not.toContain('"decision"');
      }
    });
  }

  test("last warns against a preamble that would become the annotated reply", () => {
    expect(readFileSync(join(root, "commands", "plannotator-last.md"), "utf8")).toContain(
      "Do not send a commentary or status message",
    );
  });
});

describe("ZCode plugin skill and docs", () => {
  test("the knowledge skill has the frontmatter ZCode discovers", () => {
    const text = readFileSync(join(root, "skills", "plannotator", "SKILL.md"), "utf8");
    const frontmatter = text.split("---")[1] ?? "";
    expect(frontmatter).toContain("name: plannotator");
    expect(frontmatter).toContain("description:");
    expect(text).toContain("plannotator --help");
  });

  test("carries the English and Chinese READMEs", () => {
    for (const name of ["README.md", "README_CN.md"]) {
      const path = join(root, name);
      expect(statSync(path).isFile()).toBe(true);
      expect(readFileSync(path, "utf8")).toContain("plannotator");
    }
  });
});
