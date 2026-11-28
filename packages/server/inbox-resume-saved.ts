/**
 * The saved line's Resume (approval "resume-on-reply", option B, 2026-11-28): a person's reply saved for a session that
 * has ended ("Saved for OpenCode. That session has ended; it gets this only if it's resumed.") brings that same session
 * back, with its memory, and it takes the reply that waited. Bun only: the Pi server has no Inbox.
 *
 *   POST /api/inbox/messages/:id/resume   `{ serverSession }`
 *
 * `:id` is the saved reply. Only for a session this machine's agent resumes from outside (`LaunchHost.adopts`;
 * OpenCode), asked through a waking connection and ended as the server reads it. The reply takes a launch that adopts
 * the session (`adopted_session`, inbox-launch.ts `run`); it keeps no placeholder, so it stays that session's to deliver,
 * once, whenever it polls, and any later reply waits behind it in order. Pressed again while it starts: the same answer,
 * nothing more. After a start that failed (the reply still saved): it starts once more. Refused before anything is
 * written as a reply's start row is (`replyLaunchRefusal`), and by `prepare` (no agent, no folder). A linked machine's
 * request reaches here only for a press in a window there (`startsAgentThere`, the door's `window`).
 */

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

export function createInboxResumeSaved(options: {
  store: {
    message(id: string): InboxMessage | null | undefined;
    threadMessageIds(threadId: string): readonly string[];
    resumeSavedLaunch(messageId: string, launch: NonNullable<InboxMessage["launch"]>): InboxMessage;
  };
  launch: Pick<InboxLaunch, "enabled" | "target" | "prepare" | "abandon" | "begin" | "resumeAgain" | "resumes" | "gone">;
  live: { askerLive(session: string): boolean };
  resolveProject: (path: string) => Promise<InboxProject>;
  serverSession: string;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  json: (body: unknown, status?: number) => Response;
}) {
  const { store, launch, json } = options;

  const resume = async (messageId: string, door: { window: boolean; from: InboxLaunchFrom | null } | null): Promise<Response> => {
    const saved = store.message(messageId);
    const asked = saved?.reply_to ? store.message(saved.reply_to) : null;
    const author = asked?.author.kind === "agent" ? asked.author : null;
    if (!saved || saved.author.kind !== "person" || !author?.session) throw new InboxError("message_not_found", `No saved reply ${messageId}.`);
    const session = author.session;
    const answer = (message: InboxMessage) => json({ message: store.message(message.id) ?? message });
    // Already on its way (a second press, a later reply's Resume): never a second start; after a failed one, again.
    const pending = pendingSavedResume(store.threadMessageIds(saved.thread_id).map((id) => store.message(id)), session);
    if (pending) {
      if (door && !door.window) throw replyLaunchRefusal({ door, switchOn: true, askerEnded: () => true })!;
      launch.resumeAgain(pending);
      return answer(pending);
    }
    // Taken meanwhile (the session came back by itself, or the press came twice): nothing to start.
    if (saved.delivery || saved.launch) return answer(saved);
    const refused = replyLaunchRefusal({ door, switchOn: launch.enabled(), askerEnded: () => replacesEndedAsker(asked, thereInThread(options.live, launch, saved.thread_id)) });
    if (refused) throw refused;
    // The session's own folder when it wrote from another one (where its agent keeps it), else the thread's project.
    const project = asked!.from_project?.root ? await options.resolveProject(asked!.from_project.root) : null;
    const target = launch.target({ launch: { agent: author.host, project_id: project?.id ?? saved.project_id, resume: session } });
    if (!target) throw new InboxError("launch_off", "Starting agents from the Inbox is off. Turn it on in Settings → Agents.");
    const prepared = await launch.prepare(target, { name: null, body: saved.body, resolveProject: options.resolveProject, from: door?.from ?? null });
    let written: InboxMessage;
    try {
      written = store.resumeSavedLaunch(saved.id, prepared.launch);
    } catch (error) {
      launch.abandon(prepared.launch, prepared.project);
      throw error;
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
