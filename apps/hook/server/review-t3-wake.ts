/**
 * Send on a code review opened from a T3 Code thread whose Claude T3 stopped.
 *
 * T3 stops a thread's Claude once it has been idle a while; the review server
 * outlives it (its own process group and scope, launch.ts). The decision
 * reaches the conversation through the Claude Code mod in that Claude (its
 * lease, review-agent-watch.ts), so with Claude stopped nobody can take it.
 * T3 starts the thread's Claude again for a new turn, and the mod there takes
 * the lease back (`restore` in hooks/mod/controller.ts). So when Send finds
 * the thread's Claude stopped, this puts one short turn into the thread
 * (`t3 thread send`, the Inbox's T3 way in, inbox-t3-local.ts), waits for the
 * lease to be held again, and Send then goes through as it always did.
 *
 * - Only a Claude Code mod launch by a T3 thread's own Claude
 *   (`CLAUDE_CODE_ENTRYPOINT=t3-code` beside `T3CODE_THREAD_ID`, and the
 *   session tag that Claude's mod sets, exactly `t3:<that thread>`), on a
 *   machine with T3's `t3` command. Anything else runs exactly as before.
 * - The thread's Claude still runs: nothing is sent and Send is as before.
 * - Once per review: the turn goes in at most once, whatever the retries,
 *   double clicks or tabs (Sends that overlap share one revive,
 *   `oneReviveAtATime`). Only a send T3 said it did not take (no T3 server
 *   runs, or no such thread) may be tried again by a later Send.
 * - Inside the page's 30 s (DECISION_SEND_TIMEOUT_MS): the send may take
 *   `REVIEW_T3_WAKE_SEND_MS`, the wait for the lease `REVIEW_T3_RETURN_WAIT_MS`.
 *   Not back by then, Send answers `409 agent_away` (draft kept, Retry), and a
 *   Retry waits again without a second turn. A send T3's command answered
 *   with an error (a deleted thread) is not waited on: Send answers at once.
 * - While stopped, Send's presence is "away", never "here" (a fresh lease
 *   whose process is gone would take a decision nobody delivers) nor "gone"
 *   (a Send brings it back). For the same reason the page is never told the
 *   agent is gone while T3 can start it again (`endServer`). The review still
 *   ends as any local review does (review-agent-watch.ts
 *   `endReviewWhenAgentGone`): the lease unrenewed for two minutes and no tab
 *   open for two more, the draft kept. While a tab has it, it stays.
 */
import { INBOX_T3_THREAD_ENV, isT3ThreadId } from "@plannotator/core/inbox-types";
import { createAgentEnvironment } from "@plannotator/server/inbox-agents";
import { createT3Local, type T3Local, type T3LocalSend } from "@plannotator/server/inbox-t3-local";
import type { AgentPresence, ReviveAgent } from "@plannotator/shared/review-agent-gone";
import type { AgentWatch, endReviewWhenAgentGone } from "./review-agent-watch";

/** The review server as `endReviewWhenAgentGone` uses it. */
type EndServer = Parameters<typeof endReviewWhenAgentGone>[1];

/**
 * The turn put into the T3 thread: the agent reads it, and the person sees it
 * in their thread. True for feedback, an approval with notes, and a bare
 * approval alike (the mod starts no turn for that one: hooks/mod/delivery.ts).
 * DRAFT: the owner settles these words.
 */
export const REVIEW_T3_WAKE_MESSAGE =
  "Plannotator: the person just answered the code review you opened. If it needs anything from you, that comes in the next message. Take no action until then.";

/** The `t3 thread send` that puts the turn in may take this long. */
export const REVIEW_T3_WAKE_SEND_MS = 8_000;
/** Then T3's new Claude has this long to take the lease back. */
export const REVIEW_T3_RETURN_WAIT_MS = 12_000;
/** How often the lease is looked at while waiting. */
const LOOK_MS = 250;

/** The entrypoint T3 Code gives the Claude it runs (hooks/mod/enabled.ts `T3_ENTRYPOINT`). */
const T3_ENTRYPOINT = "t3-code";

export interface ReviewT3Wake {
  /** The watch to use instead of the mod's: "away" for Send while the thread's Claude is stopped; `ended()` is the mod's. */
  watch: AgentWatch;
  /** Wakes the thread at most once per review and waits for its Claude, within the budget. */
  revive: ReviveAgent;
  /**
   * The server as the end timer should see it: the page is never told the
   * agent is gone while T3 can start it again (a Send wakes it), and the
   * review still ends with no tab open. Answers false once decided, as the
   * server does.
   */
  endServer(server: EndServer): EndServer;
}

/** The T3 thread this review's Claude runs for, or null. */
export function reviewT3ThreadOf(env: Record<string, string | undefined>): string | null {
  const thread = env[INBOX_T3_THREAD_ENV];
  if (env.CLAUDE_CODE_ENTRYPOINT !== T3_ENTRYPOINT || !isT3ThreadId(thread)) return null;
  // Exactly the tag the thread's own Claude's mod sets (hooks/mod/register.ts): a
  // `claude` started inside the thread inherits both variables and tags itself
  // `claude-code:<id>`, and another thread's process tags `t3:<other>`. Waking
  // the thread for those puts a stray turn in it whose Claude never takes this lease.
  if (env.PLANNOTATOR_SESSION_TAG !== `t3:${thread}`) return null;
  return thread;
}

/** The wake for this review, or null when it is not a mod launch in a T3 thread's Claude. */
export function reviewT3Wake(
  watch: AgentWatch | null,
  options: {
    env?: Record<string, string | undefined>;
    t3?: Pick<T3Local, "installed" | "send">;
    sendMs?: number;
    returnWaitMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): ReviewT3Wake | null {
  const thread = reviewT3ThreadOf(options.env ?? process.env);
  if (!watch || watch.kind !== "mod" || !watch.holderStopped || !thread) return null;
  const sendMs = options.sendMs ?? REVIEW_T3_WAKE_SEND_MS;
  const returnWaitMs = options.returnWaitMs ?? REVIEW_T3_RETURN_WAIT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let t3 = options.t3 ?? null;
  const local = () => (t3 ??= createT3Local({ environment: createAgentEnvironment(), sendTimeoutMs: sendMs }));
  const holderStopped = watch.holderStopped.bind(watch);

  const presence = (): AgentPresence => {
    const seen = watch.presence();
    return holderStopped() && local().installed() ? "away" : seen;
  };

  /** Puts the turn in, never longer than `sendMs` (the command is killed then too). */
  const send = async (): Promise<T3LocalSend> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<T3LocalSend>((resolve) => {
      timer = setTimeout(() => resolve({ unknown: "no answer" }), sendMs + 500);
    });
    try {
      return await Promise.race([local().send(thread, REVIEW_T3_WAKE_MESSAGE, AbortSignal.timeout(sendMs)), late]);
    } catch (error) {
      return { unknown: error instanceof Error ? error.message : "failed" };
    } finally {
      clearTimeout(timer);
    }
  };

  // Set before the send starts and kept while the turn may have gone in.
  let woke = false;
  const revive = async () => {
    if (presence() !== "away") return;
    if (!woke) {
      woke = true;
      const sent = await send();
      // T3 said nothing was taken (no T3 server runs, or no such thread): a
      // later Send may try again, and this one is refused at once.
      if ("notRunning" in sent || ("unknown" in sent && sent.failed === "thread_gone")) {
        woke = false;
        return;
      }
      // T3's command ended with an error of its own: no Claude is coming for
      // this one, so Send is refused at once. The turn may still have gone in:
      // a Retry waits for the Claude and puts no second turn in.
      if ("unknown" in sent && sent.failed) return;
    }
    const until = now() + returnWaitMs;
    while (presence() === "away" && now() < until) await sleep(LOOK_MS);
  };

  return {
    watch: {
      kind: "mod",
      presence,
      ended: () => watch.ended(),
      holderStopped,
    },
    revive,
    endServer: (server) => ({
      setAgentGone: (gone) => server.setAgentGone(gone && !local().installed()),
      openTabs: () => server.openTabs(),
      stop: () => server.stop(),
    }),
  };
}
