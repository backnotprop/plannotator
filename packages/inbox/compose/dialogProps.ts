import type { ReactNode } from 'react';
import type { InboxDraft } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { DraftView } from '../api';
import type { ReuseSource } from '../reuse';
import type { ComposeHeld, ComposeJoined, ComposeSent } from './composeResults';
import type { ComposeCloneRequest, ComposeProjectRequest, LaunchHistory } from './model';
import type { ReviewBoxPull, ReviewBoxRequest, ReviewPullsRead } from './reviewBox';
import type { StartThreadInput } from './startThreadInput';
import type { ComposeSessionsLoader } from './useComposeSessions';

export interface ComposeRequest extends ComposeProjectRequest {
  /** A draft to reopen (the Drafts page). */
  draft?: DraftView | null;
  /** Words the message starts with (the tour's suggested request). */
  body?: string;
  /** A session to put in To (the palette's "Message <host> in <project>"). */
  session?: string | null;
  /**
   * A Board card with no thread (its opened card's "Create thread"): the
   * message starts with the card's title, so the thread's subject is the
   * title, and the window links the sent thread to the card (`ComposeSent.cardId`).
   * Saved as a draft, the draft keeps the card (`InboxDraft.card`), so sending
   * it later from Drafts still links the thread.
   */
  card?: { id: string; title: string } | null;
  /**
   * Pull requests' Launch an agent: the PRs (a stack's open layers) the new thread is for, with the hand-off's words
   * in `body`. The window keeps the sent thread as their agent's (`ComposeSent.pullKeys`). Not kept with a draft.
   */
  pulls?: InboxDraft['pulls'] | null;
  /** The thread's name as compose opens (Launch an agent: `pullHandoffThreadName`), as if the person had typed it. */
  threadName?: string;
  /** Files already in the Inbox this message starts with (an archived thread's reuse button). */
  reuse?: readonly ReuseSource[];
  /** New review: the box's rows above To (`reviewBox.ts`), filled in with a PR from its own page. */
  review?: ReviewBoxRequest | null;
  /** A failed clone's Change the URL (E5): To the same agent and machine, the folder menu open with the URL in its filter. */
  clone?: ComposeCloneRequest | null;
  /**
   * "+" on a project row (approval "launch-create-clone", F3, F5, F7): To reads "New <agent> session in <project>", the
   * agent the person started last when that machine has it (`agent`), else its first; the cursor is in the message.
   */
  start?: { projectId: string; machine: string | null; agent: string | null } | null;
  /**
   * The sidebar's Add agent (approval "inbox-agents-section"): To reads "New <agent> session" in the project the
   * person is looking at, else the most recently active (`defaultStartProject`), once the launch block is read; the
   * agent the person started last when it can start (`agent`), else the first. Nothing to start: To stays empty.
   */
  launch?: { agent: string | null } | null;
  /** Files the message starts with, uploaded as picked ones are (compose/openComposer.ts). */
  files?: readonly File[];
  /** To opens on its own list at once: the person picks a running agent or a new session (compose/openComposer.ts). */
  pickTo?: boolean;
  /** Told once this message is sent, after the window's own `onSent`, or held for another machine (`{ held }`): a plan's Send. */
  onSent?: (sent: ComposeSent | { held: ComposeHeld }) => void;
  /** New coordinator (coordinator/coordinatorCompose.tsx): the Coordinator chip in the Board chip's place, kept with a draft. */
  coordinator?: boolean;
}

export interface ComposeTransport {
  sessions: ComposeSessionsLoader;
  startThread: (input: StartThreadInput) => Promise<{ thread_id: string; coordinator?: InboxCoordinator; coordinator_error?: string; project?: { id: string; name: string; root: string } }>;
  drafts: boolean;
  uploads: boolean;
}

export interface ComposeDialogProps {
  request: ComposeRequest;
  phone: boolean;
  /** The project the person is looking at: the list's filter, or the open thread's. */
  current: { id: string | null; root: string | null; name: string | null } | null;
  /** The session the person last sent to: listed first in the picker while it is live; never put in To by itself. */
  lastSent: string | null;
  home: string | null;
  onSent: (sent: ComposeSent) => void;
  /**
   * The message went into the open thread that already had the typed name. Absent: compose never offers it (the
   * tour), and the taken name is only said.
   */
  onJoined?: (joined: ComposeJoined) => void;
  onSaved: (draft: DraftView) => void;
  onDeleted: (draft: DraftView) => void;
  onClose: () => void;
  transport?: ComposeTransport;
  /**
   * Drawn inside the dialog, after its own content (the tour's coach card): a
   * modal dialog is the top layer, so anything meant to show over it lives in
   * it. Absent: nothing.
   */
  aside?: ReactNode;
  /** The Board is on (Settings): compose offers the Board chip. Absent: off, no chip. */
  board?: boolean;
  /** Remote launch: where the person last started an agent on each machine (`launchHistory` of the list). */
  launched?: LaunchHistory;
  /** Remote launch: a new session for a linked machine is held until that machine is back. Absent: said as an error. */
  onHeld?: (held: ComposeHeld) => void;
  /** New review: the pull requests Reviews lists (`request.review`). */
  reviewPulls?: readonly ReviewBoxPull[];
  /** How the read behind `reviewPulls` went: an empty list only means "none" once it was read. */
  reviewPullsRead?: ReviewPullsRead;
  /** New review: a PR already in review was picked, so its thread opens rather than a second one starting. */
  onOpenReviewThread?: (threadId: string) => void;
  /**
   * The Launch tip (approval "launch-tip"; launchTip.ts): the Inbox has it for this page (settings `reveal.launch_tip`).
   * Compose shows it only at a plain New message whose To can start an agent, and `claim` stamps it as it shows (true:
   * this page shows it). Absent: never.
   */
  launchTip?: { claim: () => Promise<boolean> } | null;
  /**
   * This computer's own window (not over the tailnet): the folder browser may offer "Choose in Finder…" (macOS, approval
   * "inbox-launch-any-folder"). Absent: no.
   */
  localWindow?: boolean;
}
