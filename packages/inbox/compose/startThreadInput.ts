import type { ComposeStartIn } from './claudeCloud';
import type { StartToSend } from '../thread/newAgents';
import type { InboxCardGive, InboxDraft, InboxLaunchAgent, InboxLaunchTrust, InboxReviewChanges, InboxStartPlace } from '@plannotator/core/inbox-types';
import type { CoordinatorLinkedProject } from '../../shared/inbox/coordinator-types';

/** What compose sends: a new thread to one live session. */
export interface StartThreadInput {
  coordinator?: {
    /** Only from a draft of an earlier version, whose New coordinator asked for them. */
    welcome?: InboxDraft['coordinator_welcome'];
    looks_after?: 'all' | 'ticked';
    linked?: readonly CoordinatorLinkedProject[];
  };
  /** A live session, or (launch on) a new session of `agent` started in the project, a new scratch folder, or a folder under home (`~/…`); `trust`: Trust and start, on this reading. */
  to: { host: string; session: string } | { launch: ({ agent: InboxLaunchAgent; project_id: string } | { agent: InboxLaunchAgent; scratch: true } | { agent: InboxLaunchAgent; folder: string; create?: true; clone?: { url: string; branch?: string } }) & { trust?: InboxLaunchTrust; model?: string; effort?: string; start_in?: ComposeStartIn; pairing?: string; checkout?: string; place?: InboxStartPlace; also?: ({ project_id: string } | { folder: string })[] } };
  body: string;
  idempotency_key: string;
  /** The message gives this Board card to the agent: both happen, or neither. */
  card?: InboxCardGive;
  uploads?: string[];
  draft_id?: string;
  /** The thread's name (its chip): typed by the person (an agent never replaces it), or compose's suggestion with `thread_name_auto`. */
  thread_name?: string;
  /** `thread_name` is compose's suggestion the person left as it was: dropped when it cannot be used, and the agent may rename it. */
  thread_name_auto?: true;
  /** With `thread_name_auto`, from New review: a suggestion another open thread has gets " (2)", " (3)"… instead of being dropped. */
  thread_name_numbered?: true;
  /** Compose's Board chip was on: the agent is asked to track the work on the Board (approval "inbox-compose-board-chip"). */
  board_request?: true;
  /** New review on local changes: what it is of, so its row shows "Curating…" before a review arrives (none with `comments`). */
  review?: { kind: 'local'; changes: InboxReviewChanges; branch: string | null; base: string | null; folder?: string; ask: 'guide' | 'custom' | 'picture_it' | 'comments' } | { kind: 'link'; url: string; title: string; mine: boolean; ask: 'guide' | 'custom' | 'picture_it' } | { kind: 'walkthrough' };
  /** Asked from Settings -> Decision data: the agent also receives how to answer it. */
  decision_ask?: true;
  /** Settings → Rows' ask box: the agent also receives how to change the rows. */
  rows_ask?: true; /** New message's other agents (Swarm, swarm/useSwarmPicks.tsx); refused while Swarm is off. */ tags?: { host: string | null; session: string; machine?: string }[]; /** The new agents picked beside To (Swarm): started with the thread, or nothing is sent. */ starts?: StartToSend[];
}
