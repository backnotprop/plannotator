/**
 * Origin detection tests.
 *
 * Run: bun test apps/hook/server/detect-origin.test.ts
 *
 * detectOrigin reads only the env object it is given, so nothing here touches
 * process.env.
 */

import { describe, expect, test } from "bun:test";
import { detectOrigin, takeOriginFlag } from "./detect-origin";

describe("detectOrigin", () => {
  // Catches: DSH shells (DSH_SHELL=1, set by DSH for every shell child) falling
  // back to claude-code, which labels the review wrong and makes `last` read a
  // Claude transcript.
  test("a DeepSeek Harness shell is dsh", () => {
    expect(detectOrigin({ DSH_SHELL: "1", DSH_SESSION_ID: "s1" })).toBe("dsh");
  });

  // Catches: DSH_SHELL overriding the explicit override.
  test("PLANNOTATOR_ORIGIN still wins over DSH_SHELL", () => {
    expect(detectOrigin({ DSH_SHELL: "1", PLANNOTATOR_ORIGIN: "codex" })).toBe("codex");
  });

  // Catches: a runtime started from a DSH shell or terminal being mislabeled
  // dsh because DSH_SHELL is inherited by everything below it.
  // One row per agent marker: each agent started from a DSH shell carries its
  // own marker beside the inherited DSH_SHELL (and DSH_SESSION_ID), and must
  // win. Claude Code and Pi are not named in the chain, so they fall back to
  // claude-code exactly as they do outside DSH; mislabeling Claude Code as dsh
  // made its plan hook tell Claude to call DSH's exit_plan_mode.
  const inheritedDsh = { DSH_SHELL: "1", DSH_SESSION_ID: "s1", DSH_HOME: "/tmp/dsh" };
  test.each([
    ["Claude Code", { CLAUDECODE: "1" }, "claude-code"],
    ["Claude Code's Agent SDK", { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }, "claude-code"],
    ["the Claude Code mod's detached CLI", { PLANNOTATOR_SESSION_TAG: "claude-code:0b6e1c2a-4f1d-4c3e-9a51-2f7d8e9c1a20" }, "claude-code"],
    ["Pi", { PI_SESSION_ID: "pi-1" }, "claude-code"],
    ["Cursor's agent CLI", { CURSOR_AGENT: "1" }, "claude-code"],
    ["Codex", { CODEX_THREAD_ID: "t" }, "codex"],
    ["Copilot CLI", { COPILOT_CLI: "1" }, "copilot-cli"],
    ["OpenCode", { OPENCODE: "1" }, "opencode"],
    ["Gemini CLI", { GEMINI_CLI: "1" }, "gemini-cli"],
    ["Qwen Code", { QWEN_CODE_SESSION_ID: "q1" }, "qwen-code"],
    ["Qwen Code's shell tool", { QWEN_CODE: "1" }, "qwen-code"],
    ["oh-my-pi", { OMPCODE: "1" }, "oh-my-pi"],
    ["Amp (wrapper override)", { PLANNOTATOR_ORIGIN: "amp" }, "amp"],
    ["Droid (wrapper override)", { PLANNOTATOR_ORIGIN: "droid" }, "droid"],
    ["Kiro CLI (skill override)", { PLANNOTATOR_ORIGIN: "kiro-cli" }, "kiro-cli"],
    ["Mistral Vibe (skill override)", { PLANNOTATOR_ORIGIN: "mistral-vibe" }, "mistral-vibe"],
  ] as const)("%s started from a DSH shell is detected as itself", (_name, marker, origin) => {
    expect(detectOrigin({ ...inheritedDsh, ...marker })).toBe(origin);
  });

  // Catches: any value in PLANNOTATOR_SESSION_TAG hiding a real DSH shell; only
  // a well-formed `<host>:<id>` tag of a known host is a marker.
  test.each(["claude-code:", "nope:abc", "claude-code:../x", "garbage"])(
    "a malformed session tag (%s) does not hide DSH",
    (tag) => {
      expect(detectOrigin({ ...inheritedDsh, PLANNOTATOR_SESSION_TAG: tag })).toBe("dsh");
    },
  );

  // Catches: a blank marker (exported but empty) hiding a real DSH shell.
  test("an empty agent marker does not hide DSH", () => {
    expect(detectOrigin({ ...inheritedDsh, CLAUDECODE: "", CLAUDE_CODE_ENTRYPOINT: "", PI_SESSION_ID: "", CURSOR_AGENT: "", PLANNOTATOR_SESSION_TAG: "" })).toBe("dsh");
  });

  // Catches: an invalid override swallowing detection instead of falling through.
  test("an unknown PLANNOTATOR_ORIGIN falls through to DSH_SHELL", () => {
    expect(detectOrigin({ DSH_SHELL: "1", PLANNOTATOR_ORIGIN: "nope" })).toBe("dsh");
  });

  test("no fingerprint is claude-code", () => {
    expect(detectOrigin({})).toBe("claude-code");
  });

  // ZCode sets its own variables for hook processes and the Claude aliases
  // beside them; the aliases alone must not make a ZCode hook look like
  // Claude Code, and an explicit --origin must not be shadowed.
  test.each([
    ["the session id", { ZCODE_SESSION_ID: "z1" }],
    ["the project dir", { ZCODE_PROJECT_DIR: "/work/app" }],
    ["the plugin root", { ZCODE_PLUGIN_ROOT: "/cache/plugins/plannotator" }],
    ["a ZCode hook's Claude aliases", {
      ZCODE_SESSION_ID: "z1",
      CLAUDE_PROJECT_DIR: "/work/app",
      CLAUDE_SESSION_ID: "z1",
      CLAUDE_CODE_SESSION_ID: "z1",
    }],
  ] as const)("%s is zcode", (_name, marker) => {
    expect(detectOrigin(marker)).toBe("zcode");
  });

  test("--origin wins over PLANNOTATOR_ORIGIN and the environment", () => {
    expect(detectOrigin({ ZCODE_SESSION_ID: "z1", PLANNOTATOR_ORIGIN: "codex" }, "zcode")).toBe("zcode");
    expect(detectOrigin({ CODEX_THREAD_ID: "t" }, "zcode")).toBe("zcode");
  });

  test("an invalid --origin falls through to the environment", () => {
    expect(detectOrigin({ ZCODE_SESSION_ID: "z1" }, "nope")).toBe("zcode");
  });

  test("inherited object names are not origins", () => {
    expect(detectOrigin({ PLANNOTATOR_ORIGIN: "toString" })).toBe("claude-code");
    expect(detectOrigin({}, "toString")).toBe("claude-code");
  });

  test("PLANNOTATOR_ORIGIN still wins over a ZCode marker", () => {
    expect(detectOrigin({ ZCODE_SESSION_ID: "z1", PLANNOTATOR_ORIGIN: "codex" })).toBe("codex");
  });

  // A Claude Code, Pi or Cursor process started from a ZCode shell inherits
  // ZCODE_SESSION_ID/ZCODE_PROJECT_DIR; its own marker must win.
  test.each([
    ["Claude Code", { CLAUDECODE: "1" }],
    ["Claude Code's Agent SDK", { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" }],
    ["Pi", { PI_SESSION_ID: "pi-1" }],
    ["Cursor's agent CLI", { CURSOR_AGENT: "1" }],
  ] as const)("%s started from a ZCode shell is not zcode", (_name, marker) => {
    expect(detectOrigin({ ZCODE_SESSION_ID: "z1", ZCODE_PROJECT_DIR: "/work/app", ...marker })).toBe("claude-code");
  });

  // The aliases ZCode sets are also what a Claude Code hook has; without a
  // ZCODE_* marker they must stay Claude Code.
  test("the Claude aliases alone are claude-code", () => {
    expect(detectOrigin({ CLAUDE_PROJECT_DIR: "/work/app", CLAUDE_SESSION_ID: "z1" })).toBe("claude-code");
  });

  // A command agy runs carries ANTIGRAVITY_CONVERSATION_ID beside its agent
  // API's address and token; it read as claude-code (#4965).
  const agyCommand = {
    ANTIGRAVITY_CONVERSATION_ID: "3f1c2b9a-7d4e-4f10-9a2b-6c8d0e1f2a3b",
    ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:50211",
    ANTIGRAVITY_CSRF_TOKEN: "token",
  };
  test("a command Antigravity runs is antigravity", () => {
    expect(detectOrigin(agyCommand)).toBe("antigravity");
  });

  // A Claude Code started from an Antigravity shell keeps its own marker; a
  // plain Claude Code has no ANTIGRAVITY_* at all.
  test.each([
    ["Claude Code", { CLAUDECODE: "1" }],
    ["a Claude Code hook", { CLAUDE_CODE_ENTRYPOINT: "cli" }],
    ["the Claude Code mod's session", { PLANNOTATOR_SESSION_TAG: "claude-code:7c1e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f01" }],
  ] as const)("%s started from an Antigravity shell stays claude-code", (_name, marker) => {
    expect(detectOrigin({ ...agyCommand, ...marker })).toBe("claude-code");
  });

  test("an Antigravity variable without a conversation id is not antigravity", () => {
    expect(detectOrigin({ ANTIGRAVITY_APP_DATA_DIR: "/home/a/.gemini/antigravity", ANTIGRAVITY_CONVERSATION_ID: "" })).toBe("claude-code");
  });
});

describe("takeOriginFlag", () => {
  test("takes the value and leaves the rest of the command line", () => {
    expect(takeOriginFlag(["--origin", "zcode", "review", "--json"])).toEqual({
      args: ["review", "--json"],
      origin: "zcode",
    });
  });

  test("keeps a following flag instead of eating it", () => {
    expect(takeOriginFlag(["--origin", "--help"])).toEqual({ args: ["--help"] });
  });

  test("a bare --origin is removed and names no agent", () => {
    expect(takeOriginFlag(["--origin"])).toEqual({ args: [] });
  });

  test("an --origin after the subcommand is that subcommand's argument, kept as it is", () => {
    expect(takeOriginFlag(["review", "--origin"])).toEqual({ args: ["review", "--origin"] });
    expect(takeOriginFlag(["annotate", "notes.md", "--origin", "zcode"])).toEqual({
      args: ["annotate", "notes.md", "--origin", "zcode"],
    });
  });

  test("no flag leaves the arguments as they are", () => {
    expect(takeOriginFlag(["review", "docs"])).toEqual({ args: ["review", "docs"] });
  });

  test("accepts the --origin=<agent> form", () => {
    expect(takeOriginFlag(["--origin=zcode", "review"])).toEqual({ args: ["review"], origin: "zcode" });
  });

  test("an unknown value stays where it was, so it cannot be swallowed", () => {
    expect(takeOriginFlag(["--origin", "review"])).toEqual({ args: ["review"] });
    expect(takeOriginFlag(["--origin", "typo", "review"])).toEqual({ args: ["typo", "review"] });
    expect(takeOriginFlag(["--origin=nope", "review"])).toEqual({ args: ["review"] });
  });
});
