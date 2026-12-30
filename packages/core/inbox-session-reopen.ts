import { isInboxCloudHost, isInboxCloudSession } from "./inbox-cloud";
import { isInboxPermissionSession } from "./inbox-permission";
import { INBOX_ASSISTANT_WAITING_HOST, isInboxId, type InboxRunsIn } from "./inbox-types";

/** How a person gets back to one session of a thread (`GET threads/:id/sessions?reopen=`). */
export interface InboxSessionReopen {
  /** The id its conversation goes on under now; the asked one when it has not changed. */
  session: string;
  /** The command that opens it again in its folder, on the computer the thread lives on. Null while it is open, and when none is known. */
  command: string | null;
  /** It is open now. */
  open: boolean;
  /** Where, when its connection says. */
  runs_in?: InboxRunsIn;
}

/**
 * Whether an author's session id is one its agent knows. Not: a script's post (none), a launch that has not started
 * (`launch:…`), a permission prompt (`perm:…`), a cloud agent, or the id the MCP shim makes up for a client that names
 * no session (`ses_` and a ULID; OpenCode's own `ses_` ids have lowercase letters).
 */
export function inboxSessionIsAgents(host: string | null | undefined, session: string | null | undefined): session is string {
  if (!session || session.startsWith("launch:") || isInboxPermissionSession(session) || isInboxId("ses", session)) return false;
  return !isInboxCloudHost(host ?? null) && !isInboxCloudSession(session) && host !== INBOX_ASSISTANT_WAITING_HOST;
}
