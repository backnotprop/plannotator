/**
 * An environment pairing (`claude-environment`) for the cloud session tests. `claude` is a stub runner here, and every
 * call stays on this computer.
 */
import { expect } from "bun:test";
import type { InboxCloudAgentView } from "../../packages/core/inbox-cloud";
import { decodeInboxAgentPairing } from "../../packages/shared/inbox/agent-pairing";
import { createClaudeCodeSessionWaker, type ClaudeCloudRun } from "../../packages/server/inbox-claude-cloud-session";
import { doorWorld, type doorCleanups } from "./inbox-agent-door-world";

export const ALPHA = { kind: "claude-code", id: "cse_01Alpha000001", repo: "acme/api", branch: "fix-login" };
export const BETA = { kind: "claude-code", id: "cse_01Beta0000002" };

export type Answer = Awaited<ReturnType<ClaudeCloudRun>>;

export function stubClaude(onPath = true) {
  const runs: { args: string[]; stdin: string; cwd?: string; terminal?: boolean }[] = [];
  const answers: Answer[] = [];
  const run: ClaudeCloudRun = async (args, stdin, _timeoutMs, cwd, terminal) => {
    runs.push({ args, stdin, ...(cwd ? { cwd } : {}), ...(terminal ? { terminal } : {}) });
    return answers.shift() ?? { kind: "exited", code: 0, stdout: JSON.stringify({ ok: true, session_id: args[2], url: "https://claude.ai/code/session_01Run" }) };
  };
  return { runs, answers, waker: createClaudeCodeSessionWaker({ run, onPath: () => onPath }) };
}

/** `environment()` for one test file: an Inbox with one environment pairing, and doors for the sessions that call through it. */
export function cloudEnvironments(cleanups: ReturnType<typeof doorCleanups>) {
  return async function environment(claude = stubClaude(), options: { retryMs?: number } = {}) {
    const w = await doorWorld(cleanups, { sessionWakers: { "claude-code": claude.waker }, ...options });
    const paired = await w.call("/api/inbox/cloud-agents", { preset: "claude-environment" });
    expect(paired.status).toBe(200);
    const pairing = decodeInboxAgentPairing(paired.json.pairing)!;
    const agents = async () => ((await w.call("/api/inbox/cloud-agents")).json.agents as InboxCloudAgentView[]);
    const as = (session: Record<string, unknown> | undefined) => (tool: string, args: Record<string, unknown> = {}) => w.door(pairing.token, tool, args, {}, session);
    return { w, claude, parent: paired.json.agent as InboxCloudAgentView, pairing, agents, as, alpha: as(ALPHA), beta: as(BETA), none: as(undefined) };
  };
}
