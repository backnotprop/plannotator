import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runZcodeInstall } from "./zcode-install";

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "plannotator-zcode-install-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function configOf(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
}

describe("zcode-install", () => {
  test("--help succeeds before touching anything, so it is a capability probe", () => {
    expect(runZcodeInstall(["--help"])).toBe(0);
  });

  test("merges the four hooks and the MCP server, keeping unrelated entries", () => {
    const root = scratch();
    const config = join(root, "cli", "config.json");
    mkdirSync(join(root, "cli"), { recursive: true });
    writeFileSync(config, JSON.stringify({
      theme: "dark",
      hooks: {
        enabled: false,
        events: {
          Stop: [{ hooks: [{ type: "command", command: "/usr/bin/other" }] }],
          PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/usr/bin/other" }] }],
        },
      },
      mcp: { servers: { other: { command: "/usr/bin/other" } } },
    }));

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
    const merged = configOf(config);

    expect(merged.theme).toBe("dark");
    // The person turned ZCode's hooks off: that switch is theirs.
    expect(merged.hooks.enabled).toBe(false);
    expect(merged.hooks.events.Stop).toHaveLength(2);
    expect(merged.hooks.events.Stop[0]).toEqual({ hooks: [{ type: "command", command: "/usr/bin/other" }] });
    expect(merged.hooks.events.Stop[1].hooks[0]).toEqual({
      type: "process",
      command: "/opt/plannotator",
      args: ["--origin", "zcode", "zcode-stop-cache"],
      timeoutMs: 5000,
    });
    expect(merged.hooks.events.PreToolUse[0]).toEqual({ matcher: "Bash", hooks: [{ type: "command", command: "/usr/bin/other" }] });
    expect(merged.hooks.events.PreToolUse[1].matcher).toBe("EnterPlanMode");
    expect(merged.hooks.events.PreToolUse[1].hooks[0].timeoutMs).toBe(5000);
    expect(merged.hooks.events.UserPromptSubmit).toBeUndefined();
    expect(merged.hooks.events.PermissionRequest[0].matcher).toBe("ExitPlanMode");
    expect(merged.hooks.events.PermissionRequest[0].hooks[0].timeoutMs).toBe(345600000);
    expect(merged.hooks.events.SessionStart[0].matcher).toBe("compact");
    expect(merged.mcp.servers.other).toEqual({ command: "/usr/bin/other" });
    expect(merged.mcp.servers["plannotator-inbox"]).toEqual({
      type: "stdio",
      command: "/opt/plannotator",
      args: ["inbox", "mcp"],
      enabled: true,
      timeoutMs: 60000,
    });
  });

  test("a second run replaces its own entries instead of duplicating them", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, "{}");

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);

    const merged = configOf(config);
    for (const event of ["PreToolUse", "PermissionRequest", "SessionStart", "Stop"]) {
      expect(merged.hooks.events[event]).toHaveLength(1);
    }
    expect(merged.hooks.events.UserPromptSubmit).toBeUndefined();
  });

  test("a config without hooks.enabled gets it on; a second run leaves the file byte for byte", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({ theme: "dark" }));

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
    expect(configOf(config).hooks.enabled).toBe(true);
    const first = readFileSync(config, "utf8");
    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
    expect(readFileSync(config, "utf8")).toBe(first);
  });

  test("says it configured ZCode only when it added or changed something", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, "{}");
    const said: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      said.push(args.map(String).join(" "));
    });
    try {
      expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
      expect(said.some((line) => line.startsWith("Configured ZCode hooks"))).toBe(true);
      said.length = 0;
      // Hand-formatted the person's way: nothing of ours is missing, so the
      // file is neither rewritten nor reported as configured.
      const compact = JSON.stringify(configOf(config));
      writeFileSync(config, compact);
      expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
      expect(said.some((line) => line.startsWith("Configured ZCode hooks"))).toBe(false);
      expect(readFileSync(config, "utf8")).toBe(compact);
      said.length = 0;
      // A moved binary is a change.
      expect(runZcodeInstall(["--config", config, "--binary", "/usr/local/bin/plannotator"])).toBe(0);
      expect(said.some((line) => line.startsWith("Configured ZCode hooks"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  test("an entry of ours keeps what the person changed and gets only the new binary path", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({
      hooks: {
        events: {
          PermissionRequest: [{
            matcher: "ExitPlanMode",
            hooks: [{ type: "process", command: "/old/bin/plannotator", args: ["--origin", "zcode"], timeoutMs: 1000 }],
          }],
        },
      },
      mcp: {
        servers: {
          "plannotator-inbox": { type: "stdio", command: "/old/bin/plannotator", args: ["inbox", "mcp"], enabled: false, timeoutMs: 1 },
        },
      },
    }));

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
    const merged = configOf(config);
    expect(merged.hooks.events.PermissionRequest).toEqual([{
      matcher: "ExitPlanMode",
      hooks: [{ type: "process", command: "/opt/plannotator", args: ["--origin", "zcode"], timeoutMs: 1000 }],
    }]);
    // The person turned the Inbox server off: it stays off.
    expect(merged.mcp.servers["plannotator-inbox"]).toEqual({
      type: "stdio", command: "/opt/plannotator", args: ["inbox", "mcp"], enabled: false, timeoutMs: 1,
    });
  });

  test("a Plannotator entry the person wrote is left alone, and ours is not added beside it", () => {
    const root = scratch();
    const config = join(root, "config.json");
    const custom = { type: "process", command: "/usr/local/bin/plannotator", args: ["--origin=zcode", "zcode-stop-cache"], timeoutMs: 9000 };
    const customInbox = { type: "stdio", command: "/usr/local/bin/plannotator", args: ["inbox", "mcp", "--t3"] };
    writeFileSync(config, JSON.stringify({
      hooks: { enabled: true, events: { Stop: [{ hooks: [custom] }] } },
      mcp: { servers: { "plannotator-inbox": customInbox } },
    }));

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);
    const merged = configOf(config);
    expect(merged.hooks.events.Stop).toEqual([{ hooks: [custom] }]);
    expect(merged.mcp.servers["plannotator-inbox"]).toEqual(customInbox);
    expect(merged.hooks.events.PermissionRequest).toHaveLength(1);
  });

  test("leaves an unreadable config unchanged", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, "{ not json");

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(1);
    expect(readFileSync(config, "utf8")).toBe("{ not json");
  });

  test("leaves a JSON value that is not an object unchanged", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, "[]");

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(1);
    expect(readFileSync(config, "utf8")).toBe("[]");
  });

  test("leaves a foreign event of an unexpected type untouched", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({
      hooks: { enabled: true, events: { Custom: "not-an-array" } },
    }));

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);

    const merged = configOf(config);
    expect(merged.hooks.events.Custom).toBe("not-an-array");
    expect(merged.hooks.events.Stop).toHaveLength(1);
  });

  test("refuses a managed event that is not an array, leaving the file unchanged", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({ hooks: { events: { Stop: "not-an-array" } } }));
    const before = readFileSync(config, "utf8");

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(1);
    expect(readFileSync(config, "utf8")).toBe(before);
  });

  test("refuses a non-object mcp section, leaving the file unchanged", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({ mcp: [] }));
    const before = readFileSync(config, "utf8");

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(1);
    expect(readFileSync(config, "utf8")).toBe(before);
  });

  test("treats an empty config file as no settings", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, "");

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);

    const merged = configOf(config);
    expect(merged.hooks.events.Stop).toHaveLength(1);
    expect(merged.mcp.servers["plannotator-inbox"].command).toBe("/opt/plannotator");
  });

  test("recognizes a managed hook through a Windows path and leaves a zcode-named user hook alone", () => {
    const root = scratch();
    const config = join(root, "config.json");
    writeFileSync(config, JSON.stringify({
      hooks: {
        enabled: true,
        events: {
          Stop: [{
            hooks: [
              { type: "process", command: "C:\\Tools\\Plannotator.EXE", args: ["--origin", "zcode", "zcode-stop-cache"], timeoutMs: 5000 },
              { type: "process", command: "/home/u/zcode-stuff/bin/plannotator", args: ["--serve"], timeoutMs: 5000 },
            ],
          }],
        },
      },
    }));

    expect(runZcodeInstall(["--config", config, "--binary", "/opt/plannotator"])).toBe(0);

    const merged = configOf(config);
    const commands = merged.hooks.events.Stop.flatMap((group: { hooks: { command: string }[] }) =>
      group.hooks.map((hook) => hook.command),
    );
    expect(commands).toContain("/home/u/zcode-stuff/bin/plannotator");
    expect(commands).not.toContain("C:\\Tools\\Plannotator.EXE");
    expect(commands).toContain("/opt/plannotator");
  });

  test("the copied commands use the binary's absolute path, quoted", () => {
    const root = scratch();
    const config = join(root, "config.json");
    const source = join(root, "apps-commands");
    const commands = join(root, "zcode", "commands");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "plannotator-review.md"), "<!-- plannotator-managed -->\n```bash\nplannotator --origin zcode review $ARGUMENTS\n```\n");
    writeFileSync(join(source, "plannotator-inbox.md"), "<!-- plannotator-managed -->\n```bash\nplannotator inbox --open\n```\n");

    expect(runZcodeInstall([
      "--config", config,
      "--binary", "/opt/plannotator dev/bin/plannotator",
      "--commands-source", source,
      "--commands-dest", commands,
    ])).toBe(0);

    expect(readFileSync(join(commands, "plannotator-review.md"), "utf8")).toContain(
      "'/opt/plannotator dev/bin/plannotator' --origin zcode review $ARGUMENTS",
    );
    expect(readFileSync(join(commands, "plannotator-inbox.md"), "utf8")).toContain(
      "'/opt/plannotator dev/bin/plannotator' inbox --open",
    );
  });

  test("copies commands only over its own marker, and refreshes the plugin source", () => {
    const root = scratch();
    const config = join(root, "config.json");
    const commands = join(root, "zcode", "commands");
    const pluginSource = join(root, "apps-zcode");
    mkdirSync(commands, { recursive: true });
    mkdirSync(join(root, "apps-commands"), { recursive: true });
    mkdirSync(pluginSource, { recursive: true });
    writeFileSync(join(pluginSource, "README.md"), "source");

    const source = join(root, "apps-commands");
    writeFileSync(join(source, "plannotator-review.md"), "<!-- plannotator-managed -->\nreview");
    writeFileSync(join(source, "plannotator-last.md"), "<!-- plannotator-managed -->\nlast");
    writeFileSync(join(commands, "plannotator-last.md"), "my own file");

    expect(runZcodeInstall([
      "--config", config,
      "--binary", "/opt/plannotator",
      "--commands-source", source,
      "--commands-dest", commands,
      "--plugin-source", pluginSource,
      // The data folder may not exist yet: the installers no longer make it.
      "--plugin-dest", join(root, "data", "installed-plugin"),
    ])).toBe(0);

    expect(readFileSync(join(commands, "plannotator-review.md"), "utf8")).toContain("review");
    expect(readFileSync(join(commands, "plannotator-last.md"), "utf8")).toBe("my own file");
    expect(existsSync(join(root, "data", "installed-plugin", "README.md"))).toBe(true);
  });
});
