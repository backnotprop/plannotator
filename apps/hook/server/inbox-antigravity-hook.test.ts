/**
 * `plannotator inbox antigravity-hook` (inbox-antigravity-hook.ts). What regresses: a reply that decides something for
 * Antigravity (PreToolUse must print nothing, Stop an empty decision), and a step sent for a conversation the Inbox
 * did not ask for, or not sent for one it did.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { antigravityHook } from "./inbox-antigravity-hook";

const CONV = "0b5e7a52-1f0c-4c55-9d7e-2a4f1c3b9e10";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("it answers for each event and sends a step only for a conversation the Inbox asks for", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "agy-hook-"));
  roots.push(dataDir);
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ v: 1, pid: process.pid, port: 1, url: "http://127.0.0.1:1", version: "test", token: "t".repeat(32), serverSession: "s", startedAt: "now" }));
  const sent: unknown[] = [];
  const run = async (event: string, payload: object) => {
    let printed = "";
    await antigravityHook(event, {
      stdin: async () => JSON.stringify({ conversationId: CONV, ...payload }),
      env: { ANTIGRAVITY_CONVERSATION_ID: CONV },
      dataDir,
      print: (text) => (printed += text),
      fetch: (async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return new Response("{}");
      }) as unknown as typeof fetch,
    });
    return printed;
  };
  const call = { toolCall: { id: "c1", name: "run_command", args: { CommandLine: "ls" } } };
  expect(await run("PreToolUse", call)).toBe("");
  expect(await run("PostToolUse", call)).toBe("{}\n");
  expect(await run("PreInvocation", {})).toBe("{}\n");
  expect(await run("Stop", { fullyIdle: true })).toBe('{"decision":""}\n');
  expect(await run("SessionStart", {})).toBe("");
  expect(sent).toEqual([]);

  mkdirSync(join(dataDir, "inbox", "antigravity", "steps"), { recursive: true });
  writeFileSync(join(dataDir, "inbox", "antigravity", "steps", CONV), "");
  await run("PreToolUse", call);
  expect(sent).toEqual([{ event: "PreToolUse", conversation: CONV, tool: { id: "c1", name: "run_command", input: { CommandLine: "ls" } } }]);
});
