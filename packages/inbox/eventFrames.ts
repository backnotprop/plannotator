import type { InboxReplyDraftRow, InboxHealth, InboxNotifyReach, InboxRestartAgents, InboxStepsPresence, InboxWindowPermission } from '@plannotator/core/inbox-types';
import type { InboxListFrame } from '@plannotator/core/inbox-list-delta';
import { idsIn, localIdsIn, type InboxEvent, type InboxExperimentalSettings, type MachineView, type OutboxView, type TailscaleSettings, type UpdateCheckFailing } from './api';
import { tellListAsked } from './listAsked';
import { inboxUrl, rememberLocal, rememberMachine } from './inboxUrl';
import { readableEvent } from './threadReadable';
import { browserSharedEventsEnv, sharedInboxEventsSupported, subscribeOwnInboxEvents, subscribeSharedInboxEvents } from './sharedEvents';
import { parseRestartAgents } from './restartAgents';
import { readHello, type RestartHello } from './sessionAdopt';
import { scheduledFrame, scheduledMachineFrame } from './scheduled/store';
import { readRunStateFrame, runEvents } from './data/runEvents';
import { runStepsReconnected, takeRunStepsFrame } from './data/runSteps';
import { subagentsMoved, takeSubagentsFrame } from './data/subagents';
import { observePinReceipts } from './outboxReceipt';
import { shipEvents } from './data/shipEvents';
import { coordinatorEvents, rulesEvents } from './coordinator/coordinatorEvents';
import { superCountsFrame, superMachineFrame, superMachinesFrame, superOutboxFrame } from './super/superStore';
import { gridHeard } from './grid/gridOn';
import { experimentalOfFrame } from './capabilities';
import { settingsHeard } from './data/settingsTurn';
import { learnWhatsNewSeen } from './whatsNewSeen';
import { spacesHeard } from './spaces/spaceEvents';
import { threadFilesStale } from './data/queries/files';
import { noteHeard, noteLast } from './data/heard';
import { threadOfRecord } from './openThreadReads';


export interface MachineRecordFrame {
  machine: string;
  seq: number;
  live: boolean;
  record: InboxEvent | null;
}

export interface InboxEventWindow {
  id: string;
  permission: InboxWindowPermission;
  origin: string;
}

export const INBOX_EVENT_FRAMES = ['hello', 'record', 'status', 'reach', 'deliveries', 'drafts', 'ask', 'pins', 'pulls-hidden', 'priority', 'artifact-pins', 'tags', 'show', 'snoozes', 'thread-pulls', 'runs', 'run-steps', 'subagents', 'ships', 'coordinators', 'rules', 'super-counts', 'rows', 'sound', 'sidebar', 'show-archived', 'thread-visibility', 'agent-faces', 'reactions', 'capabilities', 'tailscale', 'machine', 'machines', 'cards', 'outbox', 'grid-seen', 'spaces', 'canvas', 'canvas-job', 'heartbeat', 'later'] as const;
export type InboxEventFrameName = (typeof INBOX_EVENT_FRAMES)[number];
export interface InboxEventFrame {
  /** `lost`: this stream's connection dropped; its next `hello` says it is back. */
  name: InboxEventFrameName | 'lost';
  data: string;
  id: string | null;
}

/** The live sessions moved. `carried` and `list` only from an Inbox that sends the change itself; without one, its part is read. */
export interface DeliveriesChange {
  labels: boolean;
  sessions: boolean;
  agents?: boolean;
  carried?: { runs: ReadonlySet<string>; steps: Record<string, Record<string, InboxStepsPresence>> };
  list?: InboxListFrame;
}

export interface InboxEventHandlers {
  onRecord: (event: InboxEvent | null) => void;
  onStatus: (update: InboxHealth['update'], updated?: string | null, restartClaudeCode?: number, restartAgents?: InboxRestartAgents, checkFailing?: UpdateCheckFailing | null) => void;
  onReach?: (reach: InboxNotifyReach) => void;
  onDeliveries?: (change?: DeliveriesChange) => void;
  onConnect?: (hello?: RestartHello) => void;
  onDrafts?: (threadId: string | null, row?: InboxReplyDraftRow, reread?: boolean) => void;
  onAsk?: (threadId: string) => void;
  onPins?: () => void;
  /** Hidden PRs changed (the server's inbox-pull-hidden.ts): the list, Reviews and the board read again. */
  onPullsHidden?: () => void;
  onPriority?: () => void;
  onArtifactPins?: () => void;
  onTags?: () => void;
  onCards?: () => void;
  /** A thread's steps changed, on this Inbox or a linked machine: only its checklist and coordinator row read again. */
  onSteps?: (threadId: string) => void;
  /** Show a thread, or (`page`, with no thread) a capability's page: `plannotator inbox --review` shows Reviews. */
  onShow?: (threadId: string, windowId: string, page?: 'reviews') => void;
  onSnoozes?: () => void;
  onThreadPulls?: (threadIds: string[]) => void;
  onRows?: (rows: unknown, rev: unknown, last: { prev: unknown; by: unknown }) => void;
  /** The sound's switch, volume or choice was saved in any window: its settings as the Inbox now has them. */
  onSound?: (sound: unknown, rev?: number) => void;
  onSidebar?: (sidebar: unknown, rev: unknown) => void;
  /** The list's "Show archived" was saved here, in another window or on a linked machine: `{ on, rev }`. */
  onShowArchived?: (value: unknown) => void;
  onThreadVisibility?: (value: unknown) => void;
  onAgentFaces?: (data: unknown) => void;
  onReactions?: (reactions: unknown, rev: unknown) => void;
  onCapabilities?: (capabilities: { board?: { on: boolean }; decision_mode?: { on: boolean }; steps?: { on: boolean }; float_drafts?: { on: boolean }; mark_read_warning?: { on: boolean }; straight_in?: { on: boolean }; split_view?: { on: boolean }; thread_ticks?: { on: boolean }; code_review?: { on: boolean }; full_inbox?: { on: boolean; chosen?: true }; system?: { on: boolean }; chapter_diagrams?: { on: boolean }; scheduled_threads?: { on: boolean }; experimental?: InboxExperimentalSettings; canvas?: { on: boolean } }) => void;
  onTailscale?: (tailscale: TailscaleSettings) => void;
  /** A thread's canvas changed (`canvas`), or the Inbox asks this window to draw for an agent (`canvas-job`): canvas/canvasApi.ts. */
  onCanvas?: (name: 'canvas' | 'canvas-job', data: string) => void;
  onMachine?: (frame: MachineRecordFrame) => void;
  /** `list`: the merged list's change, when a machine's list moved it (as on `deliveries`). */
  onMachines?: (machines: MachineView[], list?: InboxListFrame) => void;
  onOutbox?: (entry: OutboxView) => void;
  onCatchUp?: () => void;
  onLive?: (live: boolean) => void;
}

/** A record that can be what a window's write left in its thread: not a steps or PR line, which an agent moves. */
const carriesWrite = (record: unknown): record is InboxEvent => ['message', 'question', 'annotation'].includes((record as { kind?: string } | null | undefined)?.kind ?? '');

export function dispatchInboxFrame(frame: InboxEventFrame, handlers: InboxEventHandlers): void {
  switch (frame.name) {
    case 'heartbeat':
      return;
    case 'hello':
      noteLast(null, readHello(frame.data)?.cursor);
      observePinReceipts();
      runStepsReconnected();
      subagentsMoved(null);
      // A change while the stream was away (or not yet open): the coordinator's record is read again.
      coordinatorEvents.emit();
      rulesEvents.emit();
      handlers.onConnect?.(readHello(frame.data) ?? undefined);
      scheduledFrame('connect');
      superMachineFrame('connect');
      spacesHeard(null);
      return;
    // A local space took an event (spaces/spaceEvents.ts): an open space reads what it missed.
    case 'spaces':
      spacesHeard(frame.data);
      return;
    case 'reach':
      try {
        handlers.onReach?.(JSON.parse(frame.data) as InboxNotifyReach);
      } catch {
      }
      return;
    case 'drafts':
      try {
        const data = JSON.parse(frame.data) as { thread_id?: unknown; compose?: unknown; row?: InboxReplyDraftRow; reread?: boolean };
        if (typeof data.thread_id === 'string') handlers.onDrafts?.(data.thread_id, data.row?.thread_id === data.thread_id && typeof data.row.section === 'string' && 'reply_preview' in data.row ? data.row : undefined, data.reread);
        else if (data.compose === true) handlers.onDrafts?.(null);
      } catch {
      }
      return;
    case 'ask':
      try {
        const data = JSON.parse(frame.data) as { thread_id?: unknown };
        if (typeof data.thread_id === 'string') handlers.onAsk?.(data.thread_id);
      } catch {
      }
      return;
    case 'deliveries': {
      let labels = false;
      let sessions = false;
      let agents = false;
      let carried: DeliveriesChange['carried'];
      let list: InboxListFrame | undefined;
      try {
        const change = JSON.parse(frame.data) as { labels?: unknown; sessions?: unknown; agents?: unknown; runs?: string[]; steps?: Record<string, Record<string, InboxStepsPresence>>; list?: InboxListFrame } | null;
        labels = change?.labels === true;
        sessions = change?.sessions === true;
        // A session that ended or came back: its unfinished subagents read paused, or not.
        if (sessions) subagentsMoved(null);
        agents = change?.agents === true;
        if (Array.isArray(change?.runs) && change.steps) carried = { runs: new Set(change.runs), steps: change.steps };
        if (typeof change?.list?.list_version === 'string') list = change.list;
      } catch {
      }
      handlers.onDeliveries?.({ labels, sessions, agents, ...(carried ? { carried } : {}), ...(list ? { list } : {}) });
      scheduledFrame(null);
      return;
    }
    case 'pins':
      handlers.onPins?.();
      return;
    case 'pulls-hidden':
      handlers.onPullsHidden?.();
      return;
    case 'priority':
      handlers.onPriority?.();
      return;
    // Grid's looks changed (a phone's, another window's, a linked computer's): the list's `grid_seen` is read again.
    case 'grid-seen':
      gridHeard('grid-seen');
      return;
    // Pins, and Key, archive and trash (this machine's or a linked one's): the open threads read their files' marks again.
    case 'artifact-pins':
      handlers.onArtifactPins?.();
      threadFilesStale.emit();
      return;
    case 'tags':
      handlers.onTags?.();
      return;
    case 'cards':
      handlers.onCards?.();
      return;
    case 'show':
      try {
        const data = JSON.parse(frame.data) as { thread_id?: unknown; window?: unknown; page?: unknown };
        if (data.page === 'reviews' && typeof data.window === 'string') handlers.onShow?.('', data.window, data.page);
        else if (typeof data.thread_id === 'string' && typeof data.window === 'string') handlers.onShow?.(data.thread_id, data.window);
      } catch {
      }
      return;
    case 'snoozes':
      handlers.onSnoozes?.();
      return;
    case 'run-steps':
      // A launched agent's steps (data/runSteps.ts): the rolling lines under "<agent> is working".
      takeRunStepsFrame(frame.data);
      return;
    case 'subagents':
      takeSubagentsFrame(frame.data);
      return;
    case 'runs': {
      // A run card's state changed here: the run store reads those cards again (data/runEvents.ts).
      const change = readRunStateFrame(frame.data);
      if (change) runEvents.emit(change);
      return;
    }
    case 'ships':
      // A ship here changed: the Reviews rows read the ships again (data/ships.ts).
      shipEvents.emit();
      return;
    case 'coordinators':
      // The `coordinator` switch's record changed: it is read again (coordinator/coordinatorStore.ts).
      coordinatorEvents.emit();
      return;
    case 'rules':
      // The person's rules changed (an agent's save, Settings, a linked computer): a coordinator's page reads the ones it saved again.
      rulesEvents.emit();
      return;
    case 'super-counts':
      // Super threads' counts moved (sent only while that switch is on): merged into their store (super/superStore.ts).
      superCountsFrame(frame.data);
      return;
    case 'thread-pulls':
      try {
        const data = JSON.parse(frame.data) as { thread_ids?: unknown };
        const ids = Array.isArray(data.thread_ids) ? data.thread_ids.filter((id): id is string => typeof id === 'string') : [];
        if (ids.length > 0) handlers.onThreadPulls?.(ids);
        // Their checks or review changed: Grid, while it shows, reads the list's PR summaries again (grid/gridOn.ts).
        if (ids.length > 0) gridHeard('thread-pulls');
      } catch {
      }
      return;
    case 'rows':
      try {
        const data = JSON.parse(frame.data) as { rows?: unknown; rev?: unknown; prev?: unknown; by?: unknown };
        handlers.onRows?.(data.rows, data.rev, { prev: data.prev, by: data.by });
      } catch {
      }
      return;
    case 'sound':
      // A frame carrying a setting's new value: a settings read asked before it is read again (data/settingsTurn.ts).
      settingsHeard(['sound']);
      try {
        const data = JSON.parse(frame.data) as { sound?: unknown; rev?: unknown };
        handlers.onSound?.(data.sound, typeof data.rev === 'number' ? data.rev : undefined);
      } catch {
      }
      return;
    case 'sidebar':
      try {
        const data = JSON.parse(frame.data) as { sidebar?: unknown; rev?: unknown };
        handlers.onSidebar?.(data.sidebar, data.rev);
      } catch {
      }
      return;
    case 'thread-visibility':
      try { handlers.onThreadVisibility?.(JSON.parse(frame.data)); } catch {}
      return;
    case 'show-archived':
      try {
        handlers.onShowArchived?.(JSON.parse(frame.data));
      } catch {
      }
      return;
    case 'agent-faces':
      try {
        handlers.onAgentFaces?.(JSON.parse(frame.data));
      } catch {
      }
      return;
    case 'reactions':
      try {
        const data = JSON.parse(frame.data) as { reactions?: unknown; rev?: unknown };
        handlers.onReactions?.(data.reactions, data.rev);
      } catch {
      }
      return;
    case 'capabilities':
      try {
        const data = JSON.parse(frame.data) as { board?: { on?: unknown }; decision_mode?: { on?: unknown }; steps?: { on?: unknown }; float_drafts?: { on?: unknown }; mark_read_warning?: { on?: unknown }; straight_in?: { on?: unknown }; split_view?: { on?: unknown }; thread_ticks?: { on?: unknown }; code_review?: { on?: unknown }; full_inbox?: { on?: unknown; chosen?: unknown }; system?: { on?: unknown }; chapter_diagrams?: { on?: unknown }; scheduled_threads?: { on?: unknown }; experimental?: unknown; canvas?: { on?: unknown } };
        // The `coordinator` switch rides in `experimental`: the settings take it, and the store reads (or not) from there.
        const experimental = experimentalOfFrame(data.experimental);
        settingsHeard(data && typeof data === 'object' ? Object.keys(data) : []);
        handlers.onCapabilities?.({
          ...(typeof data.board?.on === 'boolean' ? { board: { on: data.board.on } } : {}),
          ...(typeof data.decision_mode?.on === 'boolean' ? { decision_mode: { on: data.decision_mode.on } } : {}),
          ...(typeof data.steps?.on === 'boolean' ? { steps: { on: data.steps.on } } : {}),
          ...(typeof data.float_drafts?.on === 'boolean' ? { float_drafts: { on: data.float_drafts.on } } : {}),
          ...(typeof data.mark_read_warning?.on === 'boolean' ? { mark_read_warning: { on: data.mark_read_warning.on } } : {}),
          ...(typeof data.straight_in?.on === 'boolean' ? { straight_in: { on: data.straight_in.on } } : {}),
          ...(typeof data.split_view?.on === 'boolean' ? { split_view: { on: data.split_view.on } } : {}),
          ...(typeof data.thread_ticks?.on === 'boolean' ? { thread_ticks: { on: data.thread_ticks.on } } : {}),
          ...(typeof data.code_review?.on === 'boolean' ? { code_review: { on: data.code_review.on } } : {}),
          // Code review only (reviewOnly.ts): off while the person uses the Inbox for code review only.
          ...(typeof data.full_inbox?.on === 'boolean' ? { full_inbox: { on: data.full_inbox.on, ...(data.full_inbox.chosen === true ? { chosen: true as const } : {}) } } : {}),
          ...(typeof data.system?.on === 'boolean' ? { system: { on: data.system.on } } : {}),
          ...(typeof data.chapter_diagrams?.on === 'boolean' ? { chapter_diagrams: { on: data.chapter_diagrams.on } } : {}),
          ...(typeof data.scheduled_threads?.on === 'boolean' ? { scheduled_threads: { on: data.scheduled_threads.on } } : {}),
          ...(experimental ? { experimental } : {}),
          ...(typeof data.canvas?.on === 'boolean' ? { canvas: { on: data.canvas.on } } : {}),
        });
      } catch {
      }
      return;
    case 'tailscale':
      settingsHeard(['tailscale']);
      try {
        const data = JSON.parse(frame.data) as { tailscale?: unknown };
        const tailscale = data.tailscale as TailscaleSettings | null | undefined;
        if (tailscale && typeof tailscale === 'object' && typeof tailscale.on === 'boolean') handlers.onTailscale?.(tailscale);
      } catch {
      }
      return;
    case 'later':
      // Send later's list changed on this Inbox (data/later.ts).
      void import('./data/later').then((mod) => mod.onLaterFrame()).catch(() => {});
      return;
    case 'canvas':
    case 'canvas-job':
      // A thread's canvas changed, or the Inbox asks this window for a drawing (sent only while the canvas is on):
      // the canvas's own module takes it, loaded on the first such frame (canvas/canvasApi.ts).
      if (handlers.onCanvas) handlers.onCanvas(frame.name, frame.data);
      else void import('./canvas/canvasApi').then((mod) => (frame.name === 'canvas' ? mod.onCanvasFrame(frame.data) : mod.onCanvasJob(frame.data))).catch(() => {});
      return;
    case 'machine':
      try {
        const data = JSON.parse(frame.data) as Partial<MachineRecordFrame>;
        if (typeof data.machine === 'string' && typeof data.seq === 'number') {
          noteHeard(data.machine, data.seq, carriesWrite(data.record) ? threadOfRecord(data.record) : null);
          const machineKind = (data.record as { kind?: unknown } | undefined)?.kind;
          // Another machine's steps line names one of its threads: its checklist and coordinator row read again, as for this
          // Inbox's own (never the list, a thread or a notification).
          if (machineKind === 'steps') {
            const threadId = (data.record as { thread_id?: unknown }).thread_id;
            if (typeof threadId === 'string') handlers.onSteps?.(threadId);
            return;
          }
          // Its PR line: that thread's PR button and an open card read again (its PRs are read on that machine), as for
          // this Inbox's own `thread-pulls`; never the list, a thread or a notification.
          if (machineKind === 'thread_pull') {
            const threadId = (data.record as { thread_id?: unknown }).thread_id;
            if (typeof threadId === 'string') handlers.onThreadPulls?.([threadId]);
            return;
          }
          rememberMachine(idsIn(data.record), data.machine);
          handlers.onMachine?.({ machine: data.machine, seq: data.seq, live: data.live === true, record: (data.record as InboxEvent | undefined) ?? null });
          scheduledMachineFrame((data.record as InboxEvent | undefined) ?? null);
          superMachineFrame((data.record as InboxEvent | undefined) ?? null);
        }
      } catch {
      }
      return;
    case 'machines':
      try {
        const data = JSON.parse(frame.data) as { machines?: unknown; list?: InboxListFrame };
        if (Array.isArray(data.machines)) {
          handlers.onMachines?.(data.machines as MachineView[], typeof data.list?.list_version === 'string' ? data.list : undefined);
          superMachinesFrame(data.machines as MachineView[]);
        }
      } catch {
      }
      return;
    case 'outbox':
      try {
        const data = JSON.parse(frame.data) as OutboxView;
        if (typeof data.key === 'string' && typeof data.machine === 'string') {
          observePinReceipts(data);
          handlers.onOutbox?.(data);
          superOutboxFrame(data);
        }
      } catch {
      }
      return;
    case 'record': {
      let parsed: InboxEvent | null = null;
      try {
        parsed = readableEvent(JSON.parse(frame.data) as InboxEvent);
      } catch {
      }
      noteHeard(null, frame.id === null ? null : Number(frame.id));
      if (parsed) rememberLocal(localIdsIn(parsed));
      handlers.onRecord(parsed);
      if (parsed) scheduledFrame(parsed);
      return;
    }
    case 'status':
      try {
        const data = JSON.parse(frame.data) as {
          update: InboxHealth['update'];
          updated?: string | null;
          restart_claude_code?: unknown;
          restart_agents?: unknown;
          update_check_failing?: UpdateCheckFailing | null;
          whats_new_seen?: string | null;
        };
        // What's new looked at in another window: this one's Help menu dot goes at once (whatsNewSeen.ts).
        learnWhatsNewSeen(data);
        handlers.onStatus(
          data.update,
          'updated' in data ? (data.updated ?? null) : undefined,
          typeof data.restart_claude_code === 'number' ? data.restart_claude_code : undefined,
          parseRestartAgents(data.restart_agents) ?? undefined,
          'update_check_failing' in data ? (data.update_check_failing ?? null) : undefined,
        );
      } catch {
      }
      return;
  }
}

export function openInboxEventFrames(cursor: number, onFrame: (frame: InboxEventFrame) => void, win?: InboxEventWindow): () => void {
  const query = new URLSearchParams({ cursor: String(cursor), machines: '1' });
  if (win) {
    query.set('window', win.id);
    query.set('permission', win.permission);
    query.set('origin', win.origin);
    const { list, list_agents } = tellListAsked();
    query.set('list', list);
    if (list_agents) query.set('list_agents', '1');
  }
  const source = new EventSource(inboxUrl(`/events?${query}`));
  for (const name of INBOX_EVENT_FRAMES) {
    source.addEventListener(name, (event) => {
      const message = event as MessageEvent<string>;
      onFrame({ name, data: typeof message.data === 'string' ? message.data : '', id: message.lastEventId || null });
    });
  }
  source.addEventListener('error', () => onFrame({ name: 'lost', data: '', id: null }));
  return () => source.close();
}

export function subscribeInboxEvents(cursor: number, handlers: InboxEventHandlers, win?: InboxEventWindow): () => void {
  noteHeard(null, cursor);
  if (win && sharedInboxEventsSupported()) {
    return subscribeSharedInboxEvents(cursor, handlers, win, browserSharedEventsEnv({ open: openInboxEventFrames, dispatch: dispatchInboxFrame }));
  }
  if (win && typeof document !== 'undefined') {
    return subscribeOwnInboxEvents(cursor, handlers, win, {
      open: openInboxEventFrames,
      dispatch: dispatchInboxFrame,
      lifecycle: { document, window },
      isVisible: () => document.visibilityState === 'visible',
    });
  }
  return openInboxEventFrames(cursor, (frame) => dispatchInboxFrame(frame, handlers), win);
}
