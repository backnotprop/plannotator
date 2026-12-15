/**
 * What each agent of this computer runs in (`InboxRunsIn`: Rex, Herdr, T3 Code, Orca, Conductor, a plain terminal, the
 * Inbox's background, the cloud), for a coordinator's `show`, `agent` and `agents`, and for its `close`
 * (inbox-agent-close.ts). docs/agent-guides/inbox-launch.md, "What an agent runs in".
 *
 * From what the Inbox already holds, nothing asked of any app: the launch that started the session, then the place its
 * own connection says in its polls (INBOX_PLACE_POLL_FIELD). A session that says nothing is not known, never guessed.
 * `runsInReader` reads the launches once for the whole list, so a list of any length costs one pass.
 */
import { INBOX_T3_HOST, type InboxRunsIn } from "@plannotator/core/inbox-types";
import type { InboxSessionPlace } from "@plannotator/shared/inbox/connection";

export interface InboxRunsInDeps {
  /** The launch engine's `launchedSessions`. */
  launched: () => ReadonlyMap<string, { in: "rex" | "t3" | "orca" | "background" }>;
  /** Where a live session's connection says it runs (inbox-sessions.ts `saidPlaceOf`). */
  said: (session: string) => InboxSessionPlace | null;
  /** The Orca chat a session is, when it said so. */
  orcaChat: (session: string) => string | null;
  /** A cloud agent paired here, or a session moved to the person's cloud account. */
  cloud: (session: string) => boolean;
}

export type InboxRunsInReader = (session: string, host: string | null) => InboxRunsIn | null;

export function runsInReader(deps: InboxRunsInDeps): InboxRunsInReader {
  let launched: ReturnType<InboxRunsInDeps["launched"]> | null = null;
  return (session, host) => {
    if (deps.cloud(session)) return { in: "cloud" };
    launched ??= deps.launched();
    const launch = launched.get(session);
    // T3 Code and Orca hold the agent themselves; an agent the Inbox runs in the background is in no pane, whatever its
    // connection says (it may have inherited one from the Inbox's own start).
    if (launch && launch.in !== "rex") return { in: launch.in };
    if (host === INBOX_T3_HOST) return { in: "t3" };
    if (deps.orcaChat(session) !== null) return { in: "orca" };
    const said = deps.said(session);
    if (said) return said.kind === "terminal" ? { in: "terminal", app: said.app } : { in: said.kind };
    return launch ? { in: launch.in } : null;
  };
}
