/**
 * The saved line's Resume (approval "resume-on-reply", option B, 2026-11-28): a person's reply saved for a session that
 * has ended ("Saved for OpenCode. That session has ended; it gets this only if it's resumed.") brings that same session
 * back, with its memory, and it takes the reply that waited. Bun only: the Pi server has no Inbox.
 *
 *   POST /api/inbox/messages/:id/resume   `{ serverSession }`
 *
 * `:id` is the saved reply. Only for a session this machine's agent resumes from outside (`LaunchHost.adopts`;
 * OpenCode) where a process list can be read, asked through a waking connection and ended as the server reads it. The
 * reply takes a launch that adopts the session (`adopted_session`, inbox-launch.ts `run`); it keeps no placeholder, so it
 * stays that session's to deliver, once, whenever it polls, and any later reply waits behind it in order. Until the
 * start took, the reply is still only saved (`inboxSavedResume`): Send to another session or Take back drop the launch
 * and win, and the start then writes nothing. Pressed again while it starts, or at the same moment from another window:
 * the same answer, nothing more. After a start that failed: it starts once more, checked again. Refused before anything
 * is written as a reply's start row is (`replyLaunchRefusal`), and by `prepare` (no agent, no folder). A linked
 * machine's request reaches here only for a press in a window there (`startsAgentThere`, the door's `window`).
 */

import { existsSync } from "node:fs";
import type { InboxLaunchFrom, InboxMessage, InboxProject } from "@plannotator/core/inbox-types";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxLaunch } from "./inbox-launch";
import { replyLaunchRefusal } from "./inbox-reply-launch";
import { replacesEndedAsker, thereInThread } from "./inbox-sessions";

const ROUTE = /^\/api\/inbox\/messages\/([A-Za-z0-9_]+)\/resume$/;

/** The launch of this thread's saved reply that resumes `session` and has not taken yet (starting, or failed), or null. */
export function pendingSavedResume(messages: readonly (InboxMessage | null | undefined)[], session: string): InboxMessage | null {
  return messages.find((m): m is InboxMessage => !!m?.launch && m.launch.adopted_session === session && !m.launch.session_ref && !m.to && !m.launch.deleted_at) ?? null;
}

/** What a resume reads and writes of an Inbox store. */
export interface InboxResumeStore {
  message(id: string): InboxMessage | null | undefined;
  threadMessageIds(threadId: string): readonly string[];
  resumeSavedLaunch(messageId: string, launch: NonNullable<InboxMessage["launch"]>): InboxMessage | null;
  projectByRoot(root: string): InboxProject | null;
}

export function createInboxResumeSaved(options: {
  store: InboxResumeStore;
  /**
   * Multiple Inboxes: the store holding message `id` (`InboxStores.forMessage`), read again as the resume is written (the
   * person may move the thread while the launch is prepared). Absent: `store`.
   */
  storeOf?: (id: string) => InboxResumeStore;
  launch: Pick<InboxLaunch, "enabled" | "resumeTarget" | "prepare" | "abandon" | "begin" | "resumeAgain" | "resumes" | "gone">;
  live: { askerLive(session: string): boolean };
  resolveProject: (path: string) => Promise<InboxProject>;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
}) {
  const { launch, json } = options;

  const resume = async (messageId: string, door: { window: boolean; from: InboxLaunchFrom | null } | null): Promise<Response> => {
    const holder = (): InboxResumeStore => options.storeOf?.(messageId) ?? options.store;
    let store = holder();
    const saved = store.message(messageId);
    const asked = saved?.reply_to ? store.message(saved.reply_to) : null;
    const author = asked?.author.kind === "agent" ? asked.author : null;
    if (!saved || saved.author.kind !== "person" || !author?.session || !author.host) throw new InboxError("message_not_found", `No message ${messageId}.`);
    const session = author.session;
    const agent = author.host;
    const answer = (message: InboxMessage) => json({ message: store.message(message.id) ?? message });
    const pendingNow = () => pendingSavedResume(store.threadMessageIds(saved.thread_id).map((id) => store.message(id)), session);
    const refusal = () => replyLaunchRefusal({ door, switchOn: launch.enabled(), askerEnded: () => replacesEndedAsker(asked, thereInThread(options.live, launch, saved.thread_id)) });
    // Already on its way (a second press, a later reply's Resume): never a second start. After a failed one, again,
    // checked as a first press is (the switch, the session back by itself).
    if (door && !door.window) throw replyLaunchRefusal({ door, switchOn: true, askerEnded: () => true })!;
    const pending = pendingNow();
    if (pending) {
      if (!pending.launch!.error) return answer(pending);
      const refused = refusal();
      if (refused) throw refused;
      launch.resumeAgain(pending);
      return answer(pending);
    }
    // No longer only saved (moved, taken back, delivered, or the session took it after a resume): nothing to start.
    if (saved.delivery || saved.launch || saved.to || saved.taken_back_at) return answer(saved);
    const refused = refusal();
    if (refused) throw refused;
    // The folder the window names: the session's own folder when it wrote from another one and that is a project here,
    // else the thread's project. Never a project made from what the agent wrote.
    const own = asked!.from_project?.root ? store.projectByRoot(asked!.from_project.root) : null;
    const project = own && existsSync(own.root) ? own : null;
    const target = await launch.resumeTarget(agent, project?.id ?? saved.project_id, session);
    if (!target) throw new InboxError("launch_off", "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
    const prepared = await launch.prepare(target, { name: null, body: saved.body, resolveProject: options.resolveProject, from: door?.from ?? null });
    // Checked again as it is written: a press at the same moment (another window), a move or a take-back meanwhile wins,
    // and this one is a quiet no-op. Written in the Inbox holding the thread now.
    store = holder();
    const written = pendingNow() ? null : store.resumeSavedLaunch(saved.id, prepared.launch);
    if (!written) {
      launch.abandon(prepared.launch, prepared.project);
      return answer(pendingNow() ?? saved);
    }
    launch.begin(written);
    return answer(written);
  };

  return {
    async route(req: Request, url: URL, door: { window: boolean; from: InboxLaunchFrom | null } | null): Promise<Response | null> {
      const match = ROUTE.exec(url.pathname);
      if (!match) return null;
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      const body = await options.readBody(req);
      if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
      return resume(match[1]!, door);
    },
  };
}
