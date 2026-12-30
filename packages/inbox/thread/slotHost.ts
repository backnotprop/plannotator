import type { ReactNode, RefObject } from 'react';
import type { InboxListRow, InboxListSection, InboxReaction, InboxThread, InboxTourChange } from '@plannotator/core/inbox-types';
import type { CardsModel, OutboxView, SettingsModel, ThreadModel } from '../api';
import type { Route } from '../app/route';
import type { CanvasReplyFor } from '../canvas/replyPart';
import type { SearchLanding } from '../components/SearchHost';
import type { InboxToastModel } from '../components/Toast';
import type { ComposeRequest } from '../compose/ComposeDialog';
import type { MachinesModel } from '../machines';
import type { useInboxNotifications } from '../notify';
import type { PanesOnScreen } from '../panes/onScreen';
import type { PaneReads } from '../panes/paneReads';
import type { KeyedSignal } from '../signal';
import type { Stack } from '../stack';
import type { createStepsBus } from '../steps/useThreadSteps';
import type { ThreadPaneProps } from './paneProps';
import type { HeldThread } from '../data/apply/record';
import type { PaneId } from '../panes/model';

export interface ThreadSlotProps {
  paneId: PaneId;
  /** The thread this pane shows (panes/model.ts), or null. */
  threadId: string | null;
  /** Only the active pane takes the thread keys and counts messages as seen. */
  active: boolean;
  /** On the page; false: mounted off it (panes/paneKeeper.tsx), so its thread is not on screen. Default true. */
  shown?: boolean;
  /** The thread as the window holds it for this pane; absent, the slot reads it from the cache itself. */
  held?: HeldThread | null;
  host: ThreadSlotHost;
}

/**
 * What a thread slot takes from the window: the window's state and its actions on a thread. Per-pane state is not
 * here; the slot keeps it, or reads it from the window by thread id.
 */
export interface ThreadSlotHost {
  route: Route;
  routeRef: RefObject<Route>;
  /** The window's own wait before drawing a thread (a link into Reviews waits for its rows). */
  rowsPending: boolean;
  /** The full-window coordinator owns the view, including while its first read is in flight. */
  chatPage?: boolean;
  review?: Pick<import('../decisions/DecisionMode').DecisionModeProps, 'rows' | 'subscribeQuestions'> & { summary?: readonly { thread: { id: string } }[]; back?: number };
  outbox: ReadonlyMap<string, OutboxView>;
  dismissOutbox: (key: string) => void;
  /** Each pane's reads, its load, what it opened with and its look (panes/paneReads.ts). */
  paneReads: PaneReads;
  phone: boolean;
  stack: Stack;
  full: boolean;
  /** Beside other panes (panes/ThreadPanes.tsx): its ✕ closes the pane and stays with full screen's ‹ Inbox. */
  paired?: boolean;
  fromCard: string | null;
  fileOpen: boolean;
  staleNotice: ReactNode;
  /** "Reconnecting…" with its Reload while the live stream is dead (ReconnectingLine.tsx), else null. */
  reconnectLine?: ReactNode;
  /** The thread "Notify again" shows in, or null. */
  notifyAgainIn: string | null;
  notifications: ReturnType<typeof useInboxNotifications>;
  soundOn: boolean;
  settings: SettingsModel | null;
  saveTour: (change: InboxTourChange) => void;
  go: (next: Route) => void;
  leave: (next: Route) => void;
  close: (next: Route) => void;
  openCompose: (request: ComposeRequest, opener?: HTMLElement | null) => void;
  pullReviewOf: NonNullable<ThreadPaneProps['pullReview']>['linkOf'] | null;
  reviewView: ThreadPaneProps['reviewView'];
  pullsShown: boolean;
  stepsBus: ReturnType<typeof createStepsBus>;
  boardEnabled: boolean | null;
  cards: CardsModel | null;
  backToCard: () => void;
  openThreadRow: InboxListRow | null;
  snoozeBack: { until: string } | null;
  refreshThread: (threadId: string, given?: ThreadModel, reason?: 'history') => Promise<InboxThread | null>;
  readReply: (threadId: string, messageId: string) => Promise<unknown>;
  refreshList: (adopt: boolean) => Promise<unknown>;
  /** The list once it has the person's send (the store's cursor in the send's answer): the stream's, else read. */
  listOfSend: (threadId: string, seq: number) => Promise<unknown>;
  shown: InboxListSection[] | null;
  markRead: (threadId: string, read: boolean) => Promise<unknown>;
  markUnread: (threadId: string) => Promise<unknown>;
  acknowledge: (threadId: string, messageId: string, on: boolean, agent: string, reaction?: InboxReaction | null, was?: InboxReaction | null) => Promise<unknown>;
  markAction: NonNullable<ThreadPaneProps['onAction']>;
  archive: (threadId: string, rootId: string, next: boolean) => Promise<unknown>;
  moveDone: (threadId: string, done: boolean) => Promise<unknown>;
  pinnedIds: ReadonlySet<string>;
  pinsOn: boolean;
  machines: MachinesModel;
  setPin: (row: Pick<InboxListRow, 'thread_id' | 'subject'>, pinned: boolean) => Promise<unknown>;
  setPriority: (thread: InboxThread, on: boolean) => unknown;
  snoozeOn: boolean;
  snooze: (thread: InboxThread, until: string) => unknown;
  unsnooze: (thread: InboxThread) => unknown;
  setMachineUpdateOpen: (open: { id: string; snooze: boolean }) => void;
  threadAgentContext: ThreadPaneProps['agentContext'];
  replyFor: string | null;
  setReplyFor: (threadId: string | null) => void;
  draftSignals: KeyedSignal;
  filesSignals: KeyedSignal;
  ask: { side: ThreadPaneProps['onSide']; sideWords: ThreadPaneProps['onSideWords'] };
  askReply: { threadId: string; words: string } | null;
  setAskReply: (next: null) => void;
  /** What the thread's canvas puts in a thread's reply box (canvas/useThreadCanvas.tsx), until that pane takes it. */
  canvasReply: CanvasReplyFor | null;
  setCanvasReply: (next: CanvasReplyFor | null) => void;
  patchQuestions: ThreadPaneProps['onQuestions'];
  /** A run of pick saves on `threadId` (this pane's) changed or ended (App's `onPickSaves`). */
  onPickSaves: (ids: ReadonlySet<string>, paneClosed: boolean | undefined, threadId: string | null) => void;
  afterWrite: () => Promise<void>;
  rowPatches: ReadonlyMap<string, { read_at?: unknown }>;
  decideQuestion?: {
    watch: (threadId: string) => () => void;
    available: (threadId: string, question: string) => boolean;
    open: (threadId: string, question: string, opener: HTMLElement) => void;
  };
  decideInThread: (threadId: string) => ThreadPaneProps['decide'];
  searchLanding: RefObject<SearchLanding | null>;
  decideLanding: RefObject<{ messageId: string; questionKey: string } | null>;
  landed: () => void;
  trackLook: (threadId: string, look: Promise<unknown>) => void;
  seenOnSight: (threadId: string, through: number) => void;
  /** A dialog, a guide or New message is over the window. */
  covered: boolean;
  panesOnScreen: PanesOnScreen;
  setOpenThreadCovered: (covered: boolean) => void;
  listTitle: string;
  fullSidebar: boolean;
  setThreadFull: (on: boolean) => void;
  leaveFull: () => void;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  inboxLink: (href: string) => (() => void) | null;
  /** Fold a docked sidebar on screen when the list and `columns` thread columns (the open ones by default) fit only without it. */
  holdSidebarIfTight: (columns?: number) => void;
  backFromFile: RefObject<{ thread: string; name: string | null; label: string } | null>;
}
