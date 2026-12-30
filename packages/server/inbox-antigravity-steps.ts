/**
 * The rolling lines of an Antigravity conversation the Inbox did not start (docs/agent-guides/inbox-launch.md, "The
 * rolling lines"), fed by the hooks the connect step adds to `~/.gemini/config/hooks.json` (inbox-antigravity-hooks.ts).
 *
 * Antigravity never polls, so it cannot be told `steps_wanted` as a Claude Code session is. The Inbox says it with a
 * file instead: `inbox/antigravity/steps/<conversation>`, there only while some window shows a thread whose agent the
 * conversation is, or a question it asked waits to alert until its turn ends (inbox-alert-hold.ts) (`want`). A hook finds none and exits at once; finding it, it sends its step
 * (`InboxAntigravityHookFact`), and one that arrives once the file is gone is dropped here.
 *
 * Its turn is what its hooks say: the first one heard opens it, a Stop with nothing left running ends it. Nothing is
 * heard while nothing wants it, so its turn is forgotten then, and a window opened in the middle of one has it from
 * the next hook on. inbox-outside-steps.ts turns that into the line, as for Claude Code.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAntigravityConversationId, isAntigravityHookEvent, type InboxAntigravityHookFact } from "@plannotator/core/inbox-types";
import type { OutsideState } from "./inbox-outside-steps";

export interface AntigravityStepsDeps {
  /** `inbox/antigravity/steps`. */
  dir: string;
  now(): number;
  /** The conversation is live here (inbox-sessions.ts). */
  live(conversation: string): boolean;
  /** Whether the agy process a hook named still runs. */
  running(pid: number): boolean;
  /** Its turn moved: the line looks again. */
  moved(): void;
  /** Its steps, in the Claude Code plugin's shape (`InboxBridgeStep`). */
  take(conversation: string, events: unknown[]): void;
  /** Its turn ended. */
  ended(conversation: string): void;
}

export function createAntigravitySteps(deps: AntigravityStepsDeps) {
  /** The conversations asked for their steps now, each with its turn as its hooks said it. */
  const wanted = new Map<string, { busySince: number | null; idleSince: number | null; pid?: number }>();
  const write = (conversation: string, on: boolean): void => {
    try {
      if (!on) return rmSync(join(deps.dir, conversation), { force: true });
      mkdirSync(deps.dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(deps.dir, conversation), "", { mode: 0o600 });
    } catch {
      // A file that cannot be written costs this conversation its line; nothing else.
    }
  };
  // Left by an Inbox that stopped: no window of this one asked for them.
  try {
    for (const name of readdirSync(deps.dir)) rmSync(join(deps.dir, name), { force: true });
  } catch {}

  return {
    /** The Antigravity conversations whose hooks are wanted now: their files, and only theirs. */
    want(conversations: Iterable<string>): void {
      const next = new Set(conversations);
      for (const conversation of [...wanted.keys()]) {
        if (next.has(conversation)) continue;
        wanted.delete(conversation);
        write(conversation, false);
      }
      for (const conversation of next) {
        if (wanted.has(conversation)) continue;
        wanted.set(conversation, { busySince: null, idleSince: null });
        write(conversation, true);
      }
    },
    /**
     * Its turn for the line; null when nothing was heard since it was wanted, or it is gone: neither live here nor in
     * the agy its hooks named (an agy CLI conversation that never handed over is live only that way).
     */
    state(conversation: string): OutsideState | null {
      const turn = wanted.get(conversation);
      if (!turn || (turn.busySince === null && turn.idleSince === null)) return null;
      if (!deps.live(conversation) && !(turn.pid && deps.running(turn.pid))) return null;
      return { busy: turn.busySince !== null, busySince: turn.busySince, idleSince: turn.idleSince };
    },
    /** One hook's run. */
    take(fact: InboxAntigravityHookFact): void {
      const turn = wanted.get(fact.conversation);
      if (!turn) return;
      if (fact.pid) turn.pid = fact.pid;
      if (fact.event === "Stop") {
        if (!fact.idle) return;
        if (turn.busySince !== null) {
          Object.assign(turn, { busySince: null, idleSince: deps.now() });
          deps.moved();
        }
        // Said even when no earlier hook was heard: it may be wanted only since the turn's last call.
        return deps.ended(fact.conversation);
      }
      if (turn.busySince === null) {
        Object.assign(turn, { busySince: deps.now(), idleSince: null });
        deps.moved();
      }
      if (fact.event === "PreToolUse" && fact.tool) deps.take(fact.conversation, [{ kind: "tool", id: fact.tool.id, name: fact.tool.name, input: fact.tool.input }]);
      if (fact.event === "PostToolUse" && fact.tool) deps.take(fact.conversation, [{ kind: "tool_end", id: fact.tool.id, ...(fact.detail ? { detail: fact.detail } : {}), ...(fact.failed ? { failed: true } : {}), ...(fact.output ? { output: fact.output } : {}) }]);
    },
  };
}
export type AntigravitySteps = ReturnType<typeof createAntigravitySteps>;

/** A fact as the control route reads it: the hook is this computer's, but its body is checked as any. */
export function readAntigravityHookFact(body: unknown): InboxAntigravityHookFact | null {
  const value = body as Partial<InboxAntigravityHookFact> | null;
  if (!value || !isAntigravityConversationId(value.conversation) || !isAntigravityHookEvent(value.event)) return null;
  const tool = value.tool;
  if (tool !== undefined && (!tool || typeof tool.id !== "string" || typeof tool.name !== "string" || !tool.input || typeof tool.input !== "object")) return null;
  return {
    event: value.event,
    conversation: value.conversation,
    ...(tool ? { tool: { id: tool.id, name: tool.name, input: tool.input } } : {}),
    ...(value.failed === true ? { failed: true } : {}),
    ...(typeof value.detail === "string" ? { detail: value.detail } : {}),
    ...(typeof value.output === "string" ? { output: value.output } : {}),
    ...(value.event === "Stop" ? { idle: value.idle !== false } : {}),
    ...(typeof value.pid === "number" && Number.isInteger(value.pid) && value.pid > 1 ? { pid: value.pid } : {}),
  };
}
