import { INBOX_CLOUD_WAKE_TIMEOUT_MS, type InboxCloudSessionKindId } from "@plannotator/core/inbox-cloud";
import { createClaudeCodeSessionWaker } from "./inbox-claude-cloud-session";

/** The session a wake goes to: its id, and its repository and branch for a host whose wake is sent to a branch or pull request. */
export interface InboxCloudSessionTarget {
  id: string;
  repo?: string;
  branch?: string;
}

export type InboxCloudSessionSend = { kind: "started"; run_url?: string } | { kind: "gone" } | { kind: "timeout" } | { kind: "failed"; words: string };

export type InboxCloudSessionStart = { kind: "started"; id: string; run_url?: string } | { kind: "timeout" } | { kind: "failed"; words: string };

export interface InboxCloudSessionStartInput {
  /** The first prompt. */
  text: string;
  /** The checkout on this computer the session is for. */
  root: string;
  /** Its `owner/name` and branch, for a host that starts from a repository and not a folder. */
  repo?: string;
  branch?: string;
}

export interface InboxCloudSessionWaker {
  /** Why it can't wake or start one now, for Settings, else null. While blocked, a session sees replies only when it next reads its thread. */
  blocked(): string | null;
  /** What the wake goes through, for Settings ("Wakes through …"). */
  through: string;
  /** Queue `text` into the session. It answers `gone` for a session that is archived or does not exist, which then reads ended. */
  send(target: InboxCloudSessionTarget, text: string, timeoutMs: number): Promise<InboxCloudSessionSend>;
  /** Start a new session with `text` as its first prompt. Absent for a host that can't start one from here. */
  start?(input: InboxCloudSessionStartInput, timeoutMs: number): Promise<InboxCloudSessionStart>;
}

export type InboxCloudSessionWakers = Partial<Record<InboxCloudSessionKindId, InboxCloudSessionWaker>>;

export function defaultCloudSessionWakers(): InboxCloudSessionWakers {
  return { "claude-code": createClaudeCodeSessionWaker() };
}

export function sendToCloudSession(waker: InboxCloudSessionWaker, target: InboxCloudSessionTarget, text: string, timeoutMs?: number): Promise<InboxCloudSessionSend> {
  return waker.send(target, text, timeoutMs ?? INBOX_CLOUD_WAKE_TIMEOUT_MS);
}
