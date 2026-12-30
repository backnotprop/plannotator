/**
 * `plannotator inbox antigravity-hook <event>`: the hooks the connect step adds to Antigravity
 * (packages/server/inbox-antigravity-hooks.ts). Each run prints what decides nothing for its event, and sends its step
 * to the Inbox only when the Inbox asks for this conversation's steps (its file in `inbox/antigravity/steps/`, there
 * while a window shows its thread: packages/server/inbox-antigravity-steps.ts). Never anything else, exit 0 always.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { antigravityHookFact, INBOX_ANTIGRAVITY_HOOK_EVENTS, INBOX_ANTIGRAVITY_STEPS_FOLDER, INBOX_ANTIGRAVITY_STEPS_ROUTE, isAntigravityConversationId, isAntigravityHookEvent } from "@plannotator/core/inbox-types";
import { readInboxRegistry } from "@plannotator/shared/inbox/registry";
import { agyPidOf, walkAgyAncestors } from "./inbox-antigravity-command";
import { inboxDir } from "@plannotator/shared/inbox/schema";

const POST_TIMEOUT_MS = 1_000;

export interface AntigravityHookDeps {
  stdin: () => Promise<string>;
  env: Readonly<Record<string, string | undefined>>;
  dataDir: string;
  print: (text: string) => void;
  fetch?: typeof fetch;
  /** The agy process above this hook, or null. */
  agyPid?: () => number | null;
}

const agyAbove = (): number | null => (process.platform === "win32" ? null : agyPidOf(walkAgyAncestors(process.ppid).ancestors));

export async function antigravityHook(event: string, deps: AntigravityHookDeps): Promise<void> {
  if (!isAntigravityHookEvent(event)) return;
  const reply = INBOX_ANTIGRAVITY_HOOK_EVENTS[event];
  if (reply) deps.print(`${reply}\n`);
  // Read whole even when nothing is sent: Antigravity writes it all.
  const text = await deps.stdin().catch(() => "");
  const asked = (conversation: unknown) => isAntigravityConversationId(conversation) && existsSync(join(inboxDir(deps.dataDir), ...INBOX_ANTIGRAVITY_STEPS_FOLDER, conversation));
  const envConversation = deps.env.ANTIGRAVITY_CONVERSATION_ID;
  if (envConversation && !asked(envConversation)) return;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return;
  }
  const fact = antigravityHookFact(event, payload, envConversation);
  if (!fact || !asked(fact.conversation)) return;
  // Once per model call: what tells a conversation the Inbox cannot reach yet (never ran the hand-over) from a gone one.
  if (event === "PreInvocation") {
    const pid = (deps.agyPid ?? agyAbove)();
    if (pid) fact.pid = pid;
  }
  const entry = readInboxRegistry(deps.dataDir);
  if (!entry) return;
  try {
    await (deps.fetch ?? fetch)(`http://127.0.0.1:${entry.port}${INBOX_ANTIGRAVITY_STEPS_ROUTE}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${entry.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(fact),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
  } catch {
    // The Inbox is away: this step is not shown; the next one is.
  }
}
