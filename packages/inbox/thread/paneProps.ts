import type { IconName } from '../icons';
import type { ReactNode, Ref } from 'react';
import type { InboxDraft, InboxListGroupId, InboxListRow, InboxQuestion, InboxReaction, InboxRun, InboxSentRecipient, InboxThread } from '@plannotator/core/inbox-types';
import type { ThreadAttachCommand } from '@plannotator/core/inbox-wire-models';
import type { MachineView, OutboxView, ThreadModel } from '../api';
import type { CanvasReplyPart } from '../canvas/replyPart';
import type { MachinesModel } from '../machines';
import type { FrameMove } from '../fullScreenOrigin';
import type { InboxToastModel } from '../components/Toast';
import type { ReviewView } from '../pulls/reviewsModel';
import type { ReuseSource } from '../reuse';
import type { ActionMark } from '../components/ActionChecklist';
import type { OpenQuestionsDecide } from '../components/OpenQuestions';
import type { StepsSubscribe } from '../steps/useThreadSteps';
import type { TagOption } from '../tags';
import type { Signal } from '../signal';
import type { ThreadPullReview } from '../threadPulls/ThreadPulls';
import type { OpenFileRef } from '../components/ReferencedFilePane';
import type { PaneOnScreen } from '../panes/onScreen';
import type { QuestionsExtra } from './questionsOnlyModel';

export interface ThreadPaneProps {
  inReviews?: boolean;
  reviewView?: ReviewView | null;
  onInReviews?: () => void;
  threadAlone?: boolean;
  /** Beside another thread pane: its ✕ closes this pane, so it stays beside ‹ Inbox (full screen, a stacked window). */
  paired?: boolean;
  fullSidebar?: boolean;
  onFull?: (on: boolean) => void;
  notice?: ReactNode;
  /** A coordinator's first message: drawn after message `after`; `hides`: the start with no goal, which is no message of the person's. */
  firstCard?: { after: string | undefined; hides: string | null; card: ReactNode };
  /** Under the bar, above the scrolling body. */
  headLine?: ReactNode;
  /** At the top of the pane's foot, above the reply box: "Reconnecting…" and its Reload when no list is beside it. */
  footNote?: ReactNode;
  thread: InboxThread;
  machine?: MachineView | null;
  onMachineUpdate?: (machineId: string) => void;
  onNewMessageWith?: (source: ReuseSource) => void;
  outbox?: readonly OutboxView[];
  /** The window's whole outbox, by key: the foot's line follows a write it held for this thread's machine until that settles. */
  outboxAll?: ReadonlyMap<string, OutboxView>;
  onDismissOutbox?: (key: string) => void;
  sent: { at: string; checked_at: string | null; read_by?: string; recipients?: InboxSentRecipient[] } | null;
  onQuestions: (messageId: string, questions: InboxQuestion[], stateKept?: boolean) => void;
  onSentRead?: (model: ThreadModel) => Promise<boolean>;
  /** A reply went to a linked machine's thread: the pane shows it once this resolves. Absent: `onChanged`. */
  onSentThere?: (messageId: string) => Promise<void>;
  onPickSaves?: (ids: ReadonlySet<string>, paneClosed?: boolean) => void;
  onChanged: () => Promise<void>;
  onTakenBack?: (draft: InboxDraft) => void;
  draftChanged?: number;
  filesChanged?: number;
  draftSignal?: Signal | null;
  filesSignal?: Signal | null;
  onClose: () => void;
  file: { id: string; version: 'current' | 'sent'; focus: string | null; linked?: string | null; view?: 'full' | 'side' | null; set?: string | null } | null;
  onOpenFile: (file: { id: string; version: 'current' | 'sent'; focus: string | null; linked?: string | null; view?: 'full' | 'side' | null; set?: string | null } | null, options?: { replace?: boolean; back?: boolean; move?: FrameMove; closes?: boolean }) => void;
  fullFromSide?: boolean;
  fullExitFile?: string | null;
  onOpenGuide: (messageId: string, at?: { path: string; line: number; side?: 'old' }) => void;
  lookSeq?: number | null;
  snoozeBack?: string | null;
  agentContext?: { source?: object | null; rows: readonly InboxListRow[]; machines: MachinesModel } | null;
  agentFilter?: string | null;
  onAgentFilter?: (agentId: string | null) => void;
  seenThrough?: number | null;
  onSeen?: (throughSeq: number) => void;
  covered?: boolean;
  /** Kept off the page by a free layout (ThreadPanes): a recording in its reply box stops. */
  parked?: boolean;
  onScreenChange?: (state: PaneOnScreen | null) => void;
  row?: InboxListRow | null;
  drawn?: InboxListGroupId | null;
  onMarkRead?: (read: boolean) => void;
  onMarkUnread?: () => void;
  onAck?: (messageId: string, on: boolean, agent: string, reaction?: InboxReaction | null, was?: InboxReaction | null) => void;
  onAction?: (messageId: string, key: string, mark: ActionMark | null, threadId: string) => Promise<InboxQuestion[] | null>;
  onArchive?: (archived: boolean) => void;
  pinned?: boolean;
  onPin?: (pinned: boolean) => void | Promise<unknown>;
  priority?: { label: string; icon: IconName; onToggle: () => void };
  onSnooze?: (until: string) => void;
  snoozeBlocked?: { name: string; onPress: () => void };
  onUnsnooze?: () => void;
  replyRequest?: string | null;
  onReplyOpened?: () => void;
  onSide?: (selected: string, source?: string) => void;
  onSideWords?: (words: string, taken?: () => void) => void;
  replyWords?: string | null;
  onReplyWordsTaken?: () => void;
  /** What the thread's canvas puts in the reply box (canvas/replyPart.ts), and that the box took it. */
  replyPart?: CanvasReplyPart | null;
  onReplyPartTaken?: () => void;
  /** How the canvas's own Send ended: it went, or it stays in the box for the person (a refused file, a choice at Send). */
  onReplyPartOutcome?: (outcome: 'sent' | 'held') => void;
  /** The reply box's + → Canvas (null: no canvas here), and the thread header's canvas button (canvas/useThreadCanvas.tsx). */
  onOpenCanvas?: (() => void) | null;
  sketchHeader?: ReactNode;
  coordinatorChat?: boolean;
  showSubagents?: () => void;
  /** A coordinator chat renders its file inside the active tab. null while the dock loads. */
  fileHost?: HTMLElement | null;
  /** Give a visible coordinator strip the first paint before changing the file route. */
  filePress?: (name: string, open: () => void) => void;
  /** More cards for "Only the questions" (thread/questionsOnlyModel.ts `QuestionsExtra`): a coordinator's passed-up items. */
  questionsExtra?: QuestionsExtra | null;
  /** A coordinator's chat: its Artifacts button and view hold every artifact of the chat and its threads. `count` null: not read yet (no button until it is). */
  coordinatorArtifacts?: { count: number | null; view: (heading: Ref<HTMLHeadingElement>) => ReactNode } | null;
  /** Deleted elsewhere while on screen: nothing can be sent or taken back; typed words stay to read. */
  gone?: boolean;
  coordinatorWorker?: boolean;
  onPaneFocus?: () => void;
  /** What `sketchHeader` draws, as a key: a phone's header gives way again when it changes (a coordinator's face and name swapped in). */
  sketchHeaderKey?: string;
  /** A name for an agent session's messages, ahead of every other (a coordinator's chat: its agent's sessions read as the coordinator). */
  speakerNames?: ReadonlyMap<string, string> | null;
  /**
   * A coordinator's chat (coordinator/coordinatorTags.ts): `@` offers what this gives (the live sessions and the kinds
   * of agent it can start), a tag stays in the words as the agent's name, and the Send carries no tags or recipients
   * beyond the coordinator. Null: an ordinary thread's tags.
   */
  tagSeam?: ((options: TagOption[]) => TagOption[]) | null;
  /**
   * New message… on a message's author name (parts/AuthorNameMenu.tsx): New message with that agent in To, as the
   * sidebar agent row's menu opens it. Null: not offered.
   */
  onMessageAgent?: { open: (session: string, opener: HTMLElement) => void } | null;
  backLabel?: string;
  fileBackLabel?: string;
  cardChip?: ReactNode;
  /** `boardCard`: the card of the session that keeps a checklist (steps/model.ts `threadBoardCard`), or null. */
  threadSteps?: { on: boolean; subscribe: StepsSubscribe; boardCard?: ((session: string | null) => { title: string; onOpen: () => void } | null) | null } | null;
  codeReview?: boolean;
  pullReview?: ThreadPullReview;
  phone?: boolean;
  stacked?: boolean;
  fileStacked?: boolean;
  /** A file a message names, open beside the thread, read only (the route's `ref=`; approval "inbox-file-refs-open-viewer"). */
  namedFile?: OpenFileRef | null;
  /** Open (or, with null, close) a file a message names beside the thread. Absent: references stay as before. */
  onOpenNamedFile?: (ref: OpenFileRef | null) => void;
  remote?: boolean | null;
  onBackToList?: (fileName: string | null) => void;
  onToast?: (toast: Omit<InboxToastModel, 'id'>) => void;
  linkOf?: (messageId?: string) => string;
  onInboxLink?: (href: string) => (() => void) | null;
  landing?: { messageId: string; terms: readonly string[]; questionKey: string | null; focus?: 'prompt' } | null;
  onLanded?: () => void;
  artifacts?: boolean;
  onArtifacts?: (open: boolean) => void;
  links?: boolean;
  onLinks?: (on: boolean) => void;
  decide?: OpenQuestionsDecide | null;
  run?: InboxRun | null;
  attachCommand?: string | null;
  attachCommands?: readonly ThreadAttachCommand[];
  loadHistory?: () => Promise<unknown>;
  onRunChanged?: () => void;
  openedWith?: ReadonlySet<string> | null;
}
