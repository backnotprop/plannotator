/**
 * Plannotator's hooks in Antigravity's global hooks file (inbox-antigravity-hooks.ts). What regresses:
 *  - another tool's hooks in the same file changed or lost, or the person's own `plannotator-inbox` replaced;
 *  - an entry from an earlier binary or data folder left stale, or the file not given back as it was;
 *  - the `/bin/sh` gate every tool call runs: starting Plannotator for a conversation nobody looks at, not starting it
 *    for one that is looked at, or printing a reply that decides a tool call (PreToolUse must print nothing).
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravityHookCommand, antigravityHooksPath, setAntigravityHooks } from "./inbox-antigravity-hooks";

const CONV = "0b5e7a52-1f0c-4c55-9d7e-2a4f1c3b9e10";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), "agy-hooks-"));
  roots.push(root);
  return root;
};

const ORCA = `{
  "orca-status": {
    "Stop": [
      { "type": "command", "command": "/bin/sh -c 'orca stop'", "timeout": 10 }
    ]
  }
}
`;

test("the hooks go in beside another tool's, follow a moved binary, and come out leaving the file as it was", () => {
  const home = scratch();
  const path = antigravityHooksPath(home);
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(path, ORCA);
  const at = { homeDir: home, self: ["/opt/plannotator"], dataDir: join(home, "data"), platform: "darwin" as const };
  expect(setAntigravityHooks(true, at)).toBeNull();
  const added = JSON.parse(readFileSync(path, "utf8"));
  expect(added["orca-status"]).toEqual(JSON.parse(ORCA)["orca-status"]);
  expect(Object.keys(added["plannotator-inbox"])).toEqual(["PreInvocation", "PreToolUse", "PostToolUse", "Stop"]);
  expect(added["plannotator-inbox"].PreToolUse[0].matcher).toBe("*");
  const once = readFileSync(path, "utf8");
  expect(setAntigravityHooks(true, at)).toBeNull();
  expect(readFileSync(path, "utf8")).toBe(once);
  expect(setAntigravityHooks(true, { ...at, self: ["/usr/local/bin/plannotator"] })).toBeNull();
  expect(readFileSync(path, "utf8")).toContain("/usr/local/bin/plannotator");
  expect(readFileSync(path, "utf8")).not.toContain("/opt/plannotator");
  expect(setAntigravityHooks(false, at)).toBeNull();
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(JSON.parse(ORCA));

  // The person's own key of that name is theirs.
  const theirs = `{ "plannotator-inbox": { "Stop": [{ "type": "command", "command": "my-script" }] } }\n`;
  writeFileSync(path, theirs);
  expect(setAntigravityHooks(true, at)).toContain("its own plannotator-inbox hooks");
  expect(setAntigravityHooks(false, at)).toContain("its own plannotator-inbox hooks");
  expect(readFileSync(path, "utf8")).toBe(theirs);
});

test.skipIf(process.platform === "win32")("the shell gate starts Plannotator only for a conversation the Inbox asks for, and otherwise answers for it", () => {
  const root = scratch();
  const dataDir = join(root, "data with 'quote");
  const bin = join(root, "fake plannotator");
  // Stands in for Plannotator: says what it was given.
  writeFileSync(bin, `#!/bin/sh\nprintf 'ran %s %s %s %s|' "$1" "$2" "$3" "$4"; cat\n`);
  chmodSync(bin, 0o755);
  const run = (event: "PreToolUse" | "Stop", env: Record<string, string>) => {
    const ran = Bun.spawnSync(["/bin/sh", "-c", antigravityHookCommand(event, [bin], dataDir, "darwin")], { stdin: new TextEncoder().encode('{"conversationId":"x"}'), env: { PATH: "/usr/bin:/bin", ...env } });
    expect(ran.exitCode).toBe(0);
    return ran.stdout.toString();
  };
  expect(run("PreToolUse", { ANTIGRAVITY_CONVERSATION_ID: CONV })).toBe("");
  expect(run("Stop", { ANTIGRAVITY_CONVERSATION_ID: CONV })).toBe('{"decision":""}\n');
  // No variable: Plannotator reads the conversation from stdin itself.
  expect(run("Stop", {})).toBe(`ran inbox antigravity-hook Stop ${dataDir}|{"conversationId":"x"}`);
  mkdirSync(join(dataDir, "inbox", "antigravity", "steps"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "antigravity", "steps", CONV), "");
  expect(run("PreToolUse", { ANTIGRAVITY_CONVERSATION_ID: CONV })).toBe(`ran inbox antigravity-hook PreToolUse ${dataDir}|{"conversationId":"x"}`);
});
