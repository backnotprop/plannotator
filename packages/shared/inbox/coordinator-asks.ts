import type { InboxCoordinatorAsk } from "./coordinator-types";
import { cleanLine, COORDINATOR_CAPS } from "./coordinator-fields";

export const ASK_USAGE = 'coordinator ask <key> --from <message> --name "<request>" --state <open|in-progress|complete> [--thread <thread>]...\ncoordinator ask <key> [--state <open|in-progress|complete>] [--thread <thread>]... [--no-thread]';
const THREAD_ID = /^[a-zA-Z0-9_]{1,80}$/;
export const isAskThreads = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every((t) => typeof t === "string" && THREAD_ID.test(t));
export const ASK_KEY_ERROR = "Use a short key with letters, digits, hyphens or underscores.";
export const ASK_STATES = ["in-progress", "open", "complete"] as const;
export const isAskState = (value: unknown): value is InboxCoordinatorAsk["state"] => ASK_STATES.some((state) => state === value);
export const isAskKey = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(value);

/** Old records have no asks. Ignore malformed entries without losing the coordinator or its other requests. */
export function coordinatorAsksOf(value: unknown): InboxCoordinatorAsk[] {
  if (!Array.isArray(value)) return [];
  const asks = new Map<string, InboxCoordinatorAsk>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { key, state, message_id } = entry;
    const name = cleanLine(entry.name, COORDINATOR_CAPS.status_line);
    if (isAskKey(key) && isAskState(state) && name && typeof message_id === "string" && THREAD_ID.test(message_id)) {
      const linked: unknown = entry.threads;
      const threads = isAskThreads(linked) ? [...new Set(linked)] : null;
      asks.set(key, { key, state, message_id, name, ...(threads ? { threads } : {}) });
    }
  }
  return [...asks.values()];
}
