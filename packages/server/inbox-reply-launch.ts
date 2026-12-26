/**
 * A reply sent to a new session in place of the one that ended (the reply box's "New Claude Code session" row):
 * `POST /api/inbox/messages/:id/reply` with `to: { launch: { agent, project_id, model?, effort?, primary_agent? } }`, compose's shape
 * (inbox-launch.ts `target`). It is checked and prepared before anything is written, as New message's launch is; the
 * reply then carries the launch and its placeholder `to` (`{ agent, launch:<id> }`) and takes the thread over, and the
 * agent starts only once the reply is written (`settle`). A replayed key answers the reply it wrote and starts nothing.
 * No Trust and start here: an untrusted folder's start fails, and its run line offers Trust folder.
 *
 * A reply to a super thread's event starts one too: a feed has no session to get it, so the new one takes the thread.
 * It may start in a new scratch folder (`{ launch: { agent, scratch: true } }`), when no project here holds the
 * event's repository.
 */

import type { InboxLaunchFrom, InboxMessage, InboxProject } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxLaunch } from "./inbox-launch";
import { INBOX_MACHINE_WINDOW_ONLY_BODY } from "./inbox-cross-site";
import { replacesEndedAsker, thereInThread } from "./inbox-sessions";

/** Whether a reply's `to` asks for a new session. */
export function replyStartsSession(to: unknown): boolean {
  return !!to && typeof to === "object" && "launch" in to;
}

/** Under the person's words, to the session they start on a super thread's event: what they answer is in the thread. */
export function inboxEventLine(id: string): string {
  return `This answers an event posted in this thread, which you have not seen. Read it first with read_thread (message_id ${id}), then answer in the thread with reply_to ${id}.`;
}

type Prepared = Awaited<ReturnType<InboxLaunch["prepare"]>>;

/** A linked machine asked through this machine's door; `window`: for a press in a window there. */
export interface ReplyLaunchDoor {
  from: InboxLaunchFrom | null;
  window: boolean;
}

const LAUNCH_OFF_HERE = "Starting agents from the Inbox is off. Turn it on in Settings → Agents.";
const LAUNCH_OFF_THERE = "Starting agents is off on that computer. Turn it on in its Settings → Agents.";

/**
 * Why a reply may not start a new session, the first that applies, or null. In this order: a linked machine's call
 * that no press in its window made (never an agent's), the switch off (its words say how to turn it on), then a
 * session asked that is still there (it gets the reply itself).
 */
export function replyLaunchRefusal(input: { door: ReplyLaunchDoor | null; switchOn: boolean; askerEnded: () => boolean }): InboxError | null {
  if (input.door && !input.door.window) return new InboxError("window_only", INBOX_MACHINE_WINDOW_ONLY_BODY.error);
  if (!input.switchOn) return new InboxError("launch_off", input.door ? LAUNCH_OFF_THERE : LAUNCH_OFF_HERE);
  if (!input.askerEnded()) return new InboxError("session_still_live", "That session is still running, so it still gets this. Nothing was changed.");
  return null;
}

export function createInboxReplyLaunch(options: {
  store: {
    replyByKey(messageId: string, key: string): InboxMessage | null;
    message(id: string): InboxMessage | null | undefined;
    threadOwner(threadId: string): { session: string } | null;
  };
  /** The folders a live coordinator's chat opens; none for any other thread. */
  opens?: (threadId: string) => Promise<readonly string[]>;
  launch: Pick<InboxLaunch, "enabled" | "target" | "prepare" | "abandon" | "begin" | "resumes" | "gone"> & Partial<Pick<InboxLaunch, "launchOfThread" | "startsIn">>;
  live: { askerLive(session: string): boolean };
  resolveProject: (path: string) => Promise<InboxProject>;
  /** The Orca chat a Claude Code session was (inbox-orca-chat-wake.ts): a reply in its place starts a new chat in Orca. */
  orcaChatOf?: (session: string) => string | null;
}) {
  return {
    /**
     * The launch a reply starts, or null when the key was sent already (the store answers the reply it wrote).
     * `door`: a linked machine asked (remote launch); its machine is recorded on the launch and named in refusals.
     */
    async prepare(messageId: string, body: Record<string, unknown>, door: ReplyLaunchDoor | null): Promise<Prepared | null> {
      if (door && !door.window) throw replyLaunchRefusal({ door, switchOn: true, askerEnded: () => true })!;
      const key = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
      if (key && options.store.replyByKey(messageId, key)) return null;
      const answered = options.store.message(messageId);
      if (!answered) throw new InboxError("message_not_found", `No message ${messageId}.`);
      // A super thread's event: no session wrote it, so only an agent that took the thread since can still get this.
      const toFeed = !!answered.super_event;
      const there = thereInThread(options.live, options.launch, answered.thread_id);
      const nobodyThere = () => {
        const owner = options.store.threadOwner(answered.thread_id);
        return !owner || !there.askerLive(owner.session);
      };
      // Only in place of a session that ended, as the window offers it: a session still there gets the reply itself.
      const refused = replyLaunchRefusal({
        door,
        switchOn: options.launch.enabled(),
        askerEnded: () => (toFeed ? nobodyThere() : replacesEndedAsker(answered, there)),
      });
      if (refused) throw refused;
      const from = door?.from ?? null;
      const asked = (body.to as { launch: unknown }).launch;
      const value = asked && typeof asked === "object" ? (asked as Record<string, unknown>) : {};
      // Only the agent, the project and the machine's model, effort and OpenCode agent: a reply never trusts a folder,
      // and makes one (a scratch folder) only for a super thread's event.
      const to = {
        launch: {
          agent: value.agent,
          ...(toFeed && value.scratch === true ? { scratch: true } : { project_id: value.project_id }),
          ...(value.model !== undefined ? { model: value.model } : {}),
          ...(value.effort !== undefined ? { effort: value.effort } : {}),
          ...(value.primary_agent !== undefined ? { primary_agent: value.primary_agent } : {}),
          // The session it replaces ran on boat: the new one starts there too (its agent has the place it had).
          ...(options.launch.launchOfThread?.(answered.thread_id)?.boat && typeof value.agent === "string" && options.launch.startsIn?.("boat", value.agent) ? { start_in: "boat" } : {}),
        },
      };
      const target = options.launch.target(to);
      if (!target) throw new InboxError("launch_off", door ? LAUNCH_OFF_THERE : LAUNCH_OFF_HERE);
      // In place of a Claude Code session that was an Orca chat: Claude Code starts as a new Orca chat, never outside
      // Orca (#3869); Orca closed then starts it in the background, and its line says so.
      const asker = answered.author.kind === "agent" ? answered.author : null;
      const inOrca = asker?.host === "claude-code" && !!asker.session && !!options.orcaChatOf?.(asker.session);
      const prepared = await options.launch.prepare(target, { name: null, body: typeof body.words === "string" ? body.words : "", resolveProject: options.resolveProject, from, ...(inOrca ? { inOrca: true } : {}) });
      // A coordinator's new session opens the folders the one it replaces did.
      const also = ((await options.opens?.(answered.thread_id)) ?? []).filter((folder) => folder !== prepared.launch.folder);
      return also.length > 0 ? { ...prepared, launch: { ...prepared.launch, also_folders: also } } : prepared;
    },

    /** After the reply's write: start the agent for a reply just written; a replay, or a write that failed (`reply` null), starts nothing. */
    settle(prepared: Prepared | null, reply: { message: InboxMessage; replayed: boolean } | null): void {
      if (!prepared) return;
      if (!reply || reply.replayed) options.launch.abandon(prepared.launch, prepared.project);
      else options.launch.begin(reply.message);
    },
  };
}
