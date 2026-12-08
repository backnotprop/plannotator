import { INBOX_CLOUD_WAKE_TIMEOUT_MS, type InboxCloudSessionKindId } from "@plannotator/core/inbox-cloud";
import { createClaudeCodeSessionWaker } from "./inbox-claude-cloud-session";

/** The session a wake goes to: its id, and its repository and branch for a host whose wake is sent to a branch or pull request. */
export interface InboxCloudSessionTarget {
  id: string;
  repo?: string;
  branch?: string;
}

export type InboxCloudSessionSend = { kind: "started"; run_url?: string } | { kind: "gone" } | { kind: "timeout" } | { kind: "failed"; words: string };

/** How the Inbox wakes one kind of cloud session. */
export interface InboxCloudSessionWaker {
  /** Whether it can wake one now. While false, a session sees replies only when it next reads its thread. */
  available(): boolean;
  /** What the wake goes through, for Settings ("Wakes through …"). */
  through: string;
  /** Queue `text` into the session. It answers `gone` for a session that is archived or does not exist, which then reads ended. */
  send(target: InboxCloudSessionTarget, text: string, timeoutMs: number): Promise<InboxCloudSessionSend>;
}

export type InboxCloudSessionWakers = Partial<Record<InboxCloudSessionKindId, InboxCloudSessionWaker>>;

export function defaultCloudSessionWakers(): InboxCloudSessionWakers {
  return { "claude-code": createClaudeCodeSessionWaker() };
}

export function sendToCloudSession(waker: InboxCloudSessionWaker, target: InboxCloudSessionTarget, text: string, timeoutMs?: number): Promise<InboxCloudSessionSend> {
  return waker.send(target, text, timeoutMs ?? INBOX_CLOUD_WAKE_TIMEOUT_MS);
}
