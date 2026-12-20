import { createPortal } from 'react-dom';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { inboxSidebarShown, type InboxSidebarItem } from '@plannotator/core/inbox-sidebar';
import { useSidebarLayout } from '../sidebarLayout';
import { drawnSidebarItems } from '../sidebarItems';
import { SidebarMenu, useSidebarMenu } from './SidebarMenu';
import type { InboxAgent, InboxHealth, InboxListRow, InboxRestartAgents } from '@plannotator/core/inbox-types';
import { inboxRowSnoozed } from '@plannotator/core/inbox-snooze';
import { restartAgentsDescription, restartAgentsLabel, restartAgentsOf } from '../restartAgents';
import type { ProjectFolder } from '../api';
import { ConnectAgentPill } from '../parts/ConnectAgentPill';
import { formatCount } from '../format';
import { CoordinatorNav } from '../coordinator/CoordinatorNav';
import { coordinatorOfChat, useCoordinators } from '../coordinator/coordinatorStore';
import { useSidebarItemLabel } from '../coordinator/foldersLabel';
import { Icon, type IconName } from '../icons';
import { pinEnds, pinnedState } from '../pins';
import { useStarPop } from '../starPop';
import type { MachinesModel } from '../machines';
import { AgentsSection, GogglesMark } from '../agents/AgentsSection';
import { SwarmsSection, useSwarmRows } from '../swarm/SwarmsSection';
import { SwarmGlyph } from '../swarm/SwarmBadge';
import { useSwarmSwitch } from '../swarm/swarmOn';
import { TagsSection, type TagsSectionProps } from './TagsSection';
import { SuperSection } from '../super/SuperSection';
import { useSuperOn } from '../super/superOn';
import { TagIcon } from './InitiativePeek';
import { useInboxAgents } from '../agentsList';
import { useSidebarSections, type SidebarSection } from '../sidebarSections';
import { useSidebar } from '../shell/sidebar';
import { usePhone } from '../phone';
import { shortProjectNames } from '../projectLabels';
import { shownProjects, type ProjectAction } from '../projectMenu';
import { projectSortControl, setProjectSort, sortProjects, useProjectSort, type ProjectSort } from '../projectSort';
import { hasMachineMark, selfMachineId } from '../inboxUrl';
import { ProjectRow } from './ProjectRow';
import type { ProjectIconPick } from '../projectPictures';
import { newSessionTip } from '../compose/model';
import { PinnedRow, type PinnedAction } from './PinnedRow';
import { useStarredAbove } from '../starredPills';
import { useInboxTheme } from '../theme';
import { TaterMark } from './TaterMark';
import { IN_DESKTOP } from '../shell/WindowStrip';
import { ProjectTip } from './ProjectRow';
import { Tip } from './Tip';
import { SectionSortToggle } from './SectionSortToggle';
import { CheckFailingRow, UpdateButton } from './Updates';
import { HelpMenu, whatsNewRelease, type HelpFeedbackTab } from './HelpMenu';
import { useWhatsNewSeen } from '../whatsNewSeen';
import { UsageRing } from './UsageRing';
import type { UpdateCheckFailing } from '../api';
import { inboxSearchShortcuts } from '../search/searchShortcut';
import { ShortcutHint, useShortcutAria, withShortcut } from '../shortcuts/hint';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { ScheduledNav } from '../scheduled/ScheduledNav';
import { SpacesNav } from '../spaces/SpacesNav';
import { useStickyHeadings } from './stickyHeadings';

export interface SidebarProps {
  page: 'inbox' | 'settings' | 'whats-new' | 'drafts' | 'board' | 'reviews' | 'prs' | 'artifacts' | 'scheduled' | 'grid' | 'accounts' | 'spaces';
  /** Spaces (the hidden switch `spaces`, spaces/SpacesRoute.tsx): the row right under Inbox, as Spaces' sidebar has it. Absent: no row. */
  onSpaces?: () => void;
  /** Grid (approval "inbox-agent-grid"): the row under Inbox, only while Settings → Capabilities → Deprecated → Grid is on. */
  onGrid?: () => void;
  /**
   * Artifacts (approval "inbox-artifact-stars"): the row in the top group (before Reviews; Customize can hide it), drawn with `onArtifacts`, that opens
   * the Artifacts wall on All. No count.
   */
  onArtifacts?: () => void;
  /**
   * The Board (approval "inbox-board", step 2): the row under Inbox, always
   * shown with `onBoard`. No count: the approval keeps the count in the
   * Board's header ("N in flight · N on you").
   */
  onBoard?: () => void;
  /** Routines: the row under Board, only while Settings → Capabilities → Routines is on. */
  onScheduled?: () => void;
  /**
   * Reviews (approvals "inbox-code-review-direction", item 4, and "inbox-reviews-page"): a row of its own (after Board when the Board is on; it needs none), shown only with
   * `onPulls` (Settings → Capabilities → Code review on). `pullsCount`: the last read's "On you".
   */
  onPulls?: () => void;
  pullsCount?: number;
  projectId: string | null;
  /** The machine the list shows (a machine's filter, its caption in Agents), or null for every machine. */
  machineId?: string | null;
  /** The agent the list shows (an agent's filter, its row in Agents, `#agent=<id>`) and its row's name, or null. */
  agentFilter?: { id: string; name: string } | null;
  /**
   * Linked machines (machines.ts): in the Agents section, each machine's agents under its name, this
   * machine first; a machine's name is a filter of the list as a project is.
   */
  machines?: MachinesModel;
  /** Rows waiting on the person, per machine id (no longer drawn: the Agents section shows no counts). */
  machineCounts?: ReadonlyMap<string, number>;
  onMachine?: (machineId: string) => void;
  /** The word on a machine opens its update dialog. Absent on a page that offers no updates. */
  onMachineUpdate?: (machineId: string) => void;
  /**
   * The Agents section (approval "inbox-agents-section", agents/AgentsSection.tsx): shown while the list names agents
   * (`agents`, agentsList.ts) or a machine is linked. `agentRows`: the window's rows, where an agent's threads are
   * found; `onAgentFilter` shows one agent's threads (null: everything again); `onMessageAgent`: New message to a
   * live agent with no thread here.
   * `onAddAgent`: New message with a new session chosen (absent: no + button). `onAddMachine`: Settings → Machines
   * (absent on an Inbox that cannot link).
   */
  agentRows?: readonly InboxListRow[];
  /**
   * The Tags section (approval "inbox-thread-tags", TagsSection.tsx), under Agents: drawn while `shown` (a tag holds
   * a thread, or the person made one). Absent (an Inbox that keeps no tags, the tour): no section.
   */
  tags?: Pick<TagsSectionProps, 'tags' | 'waiting' | 'tagId' | 'onOpen' | 'onCreate' | 'onRename' | 'onDelete' | 'colours' | 'activity'> & { shown: boolean };
  onAgentFilter?: (agentId: string | null) => void;
  onMessageAgent?: (session: string, opener: HTMLElement) => void;
  /** An agent's menu offers New message… (AgentsSection `newMessage`). Absent: not offered. */
  agentNewMessage?: { linked: boolean };
  onAddAgent?: (opener: HTMLElement) => void;
  onAddMachine?: () => void;
  /** Rows waiting on the person, all projects. */
  inboxCount: number;
  onDecide?: (opener: HTMLElement) => void;
  /** The Inbox for code review only (reviewOnly.ts): only what review needs is drawn; the Inbox row while `inboxCount` says something waits. */
  reviewOnly?: boolean;
  projects: readonly ProjectFolder[];
  /**
   * The window's name for each project (`windowProjectNames`, App.tsx), shared with the rows so a project reads
   * the same in both, the pins' tooltip and name too. Absent, or a project not in it: the server's name.
   */
  projectNames?: ReadonlyMap<string, string>;
  /** Rows waiting on the person, per project id. */
  projectCounts: ReadonlyMap<string, number>;
  /** Each project's latest activity (`projectActivity`): what "most recent" sorts Projects by. */
  projectActivity?: ReadonlyMap<string, string>;
  /**
   * The project menu (design record "inbox-project-menu"): the projects where
   * Mark all as read has something to do, and the action. Absent: no menu.
   */
  projectsReadable?: ReadonlySet<string>;
  onProjectAction?: (projectId: string, action: ProjectAction) => void;
  /**
   * The project menu's Rename… and Reset name: a name, or null for the folder's name. Offered on this
   * machine's projects only (names stay per machine). Resolves true once the list shows the new name.
   */
  onProjectRename?: (projectId: string, name: string | null) => Promise<boolean>;
  /**
   * The project menu's Set icon… (letter marks): a picture file, null to take it away, or `{ look }`, an icon picked in
   * its dialog. This machine's projects only.
   */
  onProjectPicture?: (projectId: string, pick: ProjectIconPick) => Promise<boolean>;
  /** One step of combining: `from` into `into`. Resolves true once the list shows it. */
  onProjectCombine?: (pair: { from: string; into: string; intoName: string }) => Promise<boolean>;
  /** "+" on a project row (approval "launch-create-clone", F1-F7): New message with a new session there. Absent: no "+". */
  onProjectNewSession?: (projectId: string, machine: string | null) => void;
  /** Whether a project's "+" can start anything there (its machine's agents, its folder, launch on there; `asleep`, that machine is). Absent: every row's can. */
  projectCanStart?: (project: ProjectFolder, machine: string | null, machineLaunch: boolean | null | undefined, asleep: boolean) => boolean;
  /** Says a line in the window's live region (the rename field's refusals). */
  announce?: (text: string) => void;
  /**
   * An agent row's Rename… and Reset name (agents/AgentsSection.tsx): a name, or null for its own (`own`). Resolves
   * true once it is kept. Absent: agent rows have no menu.
   */
  onAgentRename?: (agent: InboxAgent, name: string | null, own: string) => Promise<boolean>;
  /** An agent row's Stop and Delete … session… for an agent the Inbox launched (`machine`: a linked machine's id, else null). */
  onAgentStop?: (agent: InboxAgent, machine: string | null) => void;
  onAgentDelete?: (agent: InboxAgent, machine: string | null) => void;
  /** The update control's model (packages/server/inbox-updates.ts): the Update button above Settings. */
  update: InboxHealth['update'];
  restarting: boolean;
  /** This run started on a newer version: "What's new in X" above Settings until its notes were looked at, and the Help menu's dots. */
  updated: string | null;
  /**
   * Checking for updates has failed for hours (and no Update button shows):
   * the quiet "Can't check for updates" row, opening Settings → About.
   */
  checkFailing?: UpdateCheckFailing | null;
  onCheckFailing?: () => void;
  /**
   * Opens search (the approved "inbox-search" design): the field-shaped entry
   * under the Tater mark. No key hint, because no key opens it. Absent: no entry.
   */
  onSearch?: (opener: HTMLElement) => void;
  /** Compose (a new message to a connected agent): the icon button beside Search. Absent: no button. */
  onCompose?: (opener: HTMLElement) => void;
  /**
   * The threads pinned to the sidebar (approval "inbox-pinned-threads"), in
   * pin order: the Pinned section above Projects. None (or an older Inbox
   * that keeps no pins): no section at all.
   */
  pins?: readonly InboxListRow[];
  /** The thread on screen: its pinned row carries the selection pill. */
  openThreadId?: string | null;
  onOpenPin?: (row: InboxListRow) => void;
  onPinAction?: (row: InboxListRow, action: PinnedAction) => void;
  /** Drafts not sent: the Drafts row shows only while there are some. */
  draftsCount?: number;
  onDrafts?: () => void;
  /**
   * The list is on screen with no thread open: Inbox (when it shows every
   * project) or the project it shows, pressed now, refreshes it. On hover
   * its icon becomes ↻ with the tooltip "Refresh".
   */
  refreshes?: boolean;
  /** A refresh just ran (`scope`: the project, or null for Inbox): that row's ↻ turns once (the key restarts the turn). */
  refreshSpin?: { key: number; scope: string | null } | null;
  onInbox: () => void;
  onProject: (projectId: string) => void;
  onSettings: () => void;
  /** The Help menu's Keyboard shortcuts: the shortcut map (ShortcutMap.tsx). Absent, or on a phone: no such row. */
  onShortcuts?: () => void;
  /** The Help menu's Take the tour (Settings → General's). Absent: no such row. */
  onTour?: () => void;
  /** This Inbox's version: the Help menu's last line, and the release its What's new opens when this run did not update. */
  version?: string;
  onUpdate: () => void;
  onWhatsNew: (version: string) => void;
  /**
   * Claude Code sessions a restart would bring up to date (the list model's
   * `restart_claude_code`): "Reload Claude Code N" under "What's new in X",
   * opening Settings → Agents (owner approval "restart-warning"). It goes away
   * by itself once they restart. Absent or 0: no row. `restartAgents` wins
   * when given (every runtime's count; owner approval "reload-hosts").
   */
  restartClaudeCode?: number;
  restartAgents?: InboxRestartAgents;
  onRestartSessions?: () => void;
  /**
   * `GET /api/inbox/settings` `mcp_command`, for the absolute `plannotator`
   * the connect prompt names; null until the settings load.
   */
  mcpCommand?: readonly string[] | null;
  /** The foot's Connect agent pill (default true). The onboarding tour's sidebar leaves it out: it is for the person's own agents. */
  connectPrompt?: boolean;
  /**
   * Opens the Feedback dialog (components/FeedbackDialog.tsx) on a tab: the Help menu's Feedback and Common questions.
   * Absent: no "?" on the Settings row (the onboarding tour's sidebar).
   */
  onFeedback?: (tab: HelpFeedbackTab) => void;
  /** Opens the Accounts page (#accounts) from its row at the foot, the sidebar item `usage`. Absent: no row. */
  onAccounts?: () => void;
  /**
   * The settings are not read yet: the foot, and the places from Inbox on (a switch adds Board, Grid, Routines or
   * Reviews among them), stay hidden until every row is known, so none arrives late and moves the others.
   */
  footHeld?: boolean;
  /** The first list read has not landed: Agents, Pinned, Tags and Projects stay hidden rather than drawn empty and pushed down. */
  listHeld?: boolean;
  /**
   * Pinned and Projects open and close as this browser last left them (the
   * cookie in sidebarSections.ts; default true). The onboarding tour's
   * sidebar passes false: both start open whatever the cookie says.
   */
  rememberSections?: boolean;
}

const NO_MACHINES: MachinesModel = { self: null, all: [], linked: [], names: new Map(), away: new Set() };
const NO_ROWS: readonly InboxListRow[] = [];
const SETTINGS_ROWS: ReadonlySet<InboxSidebarItem> = new Set(['grid', 'board', 'scheduled', 'reviews']);

/**
 * Whether a scroll area has more below what it shows: the project list fades
 * at its foot while it does, so a list cut mid-name says it scrolls.
 */
function useMoreBelow<T extends HTMLElement>(deps: unknown) {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    read();
    el.addEventListener('scroll', read, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', read);
      observer?.disconnect();
    };
  }, [deps]);
  return [ref, more] as const;
}

/**
 * The Inbox's navigation: the Tater mark, the sections, the projects and
 * Settings. Drawn inside Workspaces' sidebar primitive (`../shell`): docked,
 * in the hover peek, and as the sheet on a phone width, which a pick closes.
 */
export function Sidebar(props: SidebarProps) {
  const restartAgents = props.restartAgents ?? restartAgentsOf(undefined, props.restartClaudeCode);
  const firstRun = props.projects.length === 0;
  const { setOpenMobile, state: shellState } = useSidebar();
  const [stripEnd, setStripEnd] = useState<Element | null>(null);
  useLayoutEffect(() => setStripEnd(document.querySelector('[data-strip-end]')), []);
  const searchKeys = useShortcutAria({ scope: inboxSearchShortcuts, action: 'openSearch' });
  const composeKeys = useShortcutAria({ scope: inboxAppShortcuts, action: 'compose' });
  const phone = usePhone();
  const superOn = useSuperOn();
  // This run's update, until its What's new was looked at (whatsNewSeen.ts): the Help menu's dots and the "What's new in
  // X" notice, which all go together, in every window. A newer release is not looked at yet, so they come back with it.
  const unseenUpdate = useWhatsNewSeen(props.updated) ? null : props.updated;
  // A project is renamed, combined, given a picture on the machine whose project it is (mark `project-writes`), and
  // combined only with another project of that machine.
  const local = (project: ProjectFolder) => !project.machine || project.machine === selfMachineId();
  const editable = (project: ProjectFolder) => hasMachineMark(local(project) ? null : project.machine, 'project-writes');
  const sameMachine = (a: ProjectFolder, b: ProjectFolder) => (local(a) ? local(b) : a.machine === b.machine);
  // A project with nothing in the list leaves the sidebar (automatic hiding); the one the list shows stays until the person leaves it.
  const held = props.page === 'inbox' ? props.projectId : null;
  // Each project by the window's one name for it (windowProjectNames, App.tsx), as the rows name it.
  const projectSort = useProjectSort();
  // Only most recent reads the activity, so another order does not sort again when a row's time changes.
  const activity = projectSort === 'recent' ? props.projectActivity : undefined;
  const shown = useMemo(
    () => sortProjects(shownProjects(props.projects, held).map((project) => ({ ...project, name: props.projectNames?.get(project.id) ?? project.name })), projectSort, activity),
    [props.projects, props.projectNames, held, projectSort, activity],
  );
  const pins = props.pins ?? [];
  // The Starred section's star pops once a star from this window is saved (starPop.ts).
  const starPop = useStarPop();
  // Pinned and Projects close like folders; closed, a section still shows where the person is (the open pinned thread, the project the list shows).
  const sections = useSidebarSections(props.rememberSections !== false);
  // "Keep starred above the list" (starredPills.ts): on, the starred threads are the list's pills and no section here.
  const [starredAbove] = useStarredAbove(props.rememberSections !== false);
  const pinnedClosed = sections.closed('pinned');
  const projectsClosed = sections.closed('projects');
  const pinOn = (row: InboxListRow) => props.page === 'inbox' && props.openThreadId === row.thread_id;
  // A closed Pinned counts the pins waiting on the person (a question, Stopped, Holds), so a Stopped thread never hides.
  // A snoozed pin stays pinned but waits with the rest of its snooze, so it is no count here.
  const pinsWaiting = pinnedClosed ? pins.filter((row) => !inboxRowSnoozed(row) && ['stop', 'hold', 'wait'].includes(pinnedState(row).kind)).length : 0;
  // One scroll area holds Pinned and Projects (no limit on pins: a long Pinned section scrolls with the projects).
  // The person's layout (approval "inbox-sidebar-customize"; core inbox-sidebar.ts): which items show, their order,
  // top or bottom. The onboarding tour's sidebar always draws the default.
  const layout = useSidebarLayout(props.rememberSections !== false);
  const [projsRef, moreProjects] = useMoreBelow<HTMLDivElement>(`${shown.length}:${pins.length}:${pinnedClosed}:${projectsClosed}:${starredAbove}:${layout.hidden.join()}`);
  /**
   * After a pin's menu acted: Move up or down keeps focus on that row's ⋯ in its new place; Unpin moves it to
   * the next pinned row's ⋯ on screen, else the first project on screen, else the Pinned header, else Inbox (never the page).
   */
  const pinFocus = useRef<{ id: string; index: number; fallback: string[]; until: number } | null>(null);
  useLayoutEffect(() => {
    const want = pinFocus.current;
    if (!want) return;
    const root = projsRef.current;
    if (Date.now() > want.until || !root) {
      pinFocus.current = null;
      return;
    }
    const lost = () => {
      const active = document.activeElement;
      return !active || active === document.body || !active.isConnected;
    };
    const index = pins.findIndex((p) => p.thread_id === want.id);
    // Still where it was: the write has not landed yet.
    if (index === want.index) return;
    pinFocus.current = null;
    if (index >= 0) {
      // Moved: the row's ⋯ in its new place.
      const own = root.querySelector<HTMLElement>(`[data-pin-more="${CSS.escape(want.id)}"]`);
      if (own && (lost() || document.activeElement === own)) own.focus({ preventScroll: true });
      return;
    }
    // Unpinned: the next pinned row's ⋯ on screen, else the first project on screen, else the Pinned header, else Inbox.
    if (!lost() && !root.contains(document.activeElement)) return;
    const next =
      want.fallback.map((id) => root.querySelector<HTMLElement>(`[data-pin-more="${CSS.escape(id)}"]`)).find((el) => el !== null) ??
      root.querySelector<HTMLElement>('.ib-proj') ??
      root.querySelector<HTMLElement>('[data-sidebar-section="pinned"]') ??
      inboxRef.current;
    next?.focus({ preventScroll: true });
  });
  const inboxRef = useRef<HTMLButtonElement>(null);
  // A coordinator's chat open: its own entry is the current one, as another destination would be.
  const coordinators = useCoordinators();
  const coordinatorChatOpen = coordinatorOfChat(coordinators, props.openThreadId) !== null;
  const foldersLabel = useSidebarItemLabel()('projects');
  const coordinatorsClosed = sections.closed('coordinators');
  const coordinatorsLabelId = useId();
  const coordinatorsBodyId = useId();
  const inboxOn = props.page === 'inbox' && props.projectId === null && !props.machineId && !props.agentFilter && !props.tags?.tagId && !coordinatorChatOpen;
  const inboxRefreshes = props.refreshes === true && props.page === 'inbox' && props.projectId === null && !props.machineId && !props.agentFilter && !props.tags?.tagId;
  const spinOf = (scope: string | null) => (props.refreshSpin && props.refreshSpin.scope === scope ? props.refreshSpin.key : null);
  const refreshHintId = useId();
  const pinnedLabelId = useId();
  const pinnedBodyId = useId();
  const projectsLabelId = useId();
  const projectsBodyId = useId();
  const agentsLabelId = useId();
  const tagsLabelId = useId();
  const tagsBodyId = useId();
  const tagsClosed = sections.closed('tags');
  const agentsBodyId = useId();
  const machineList = props.machines?.all ?? [];
  const agentsClosed = sections.closed('agents');
  // Agents shows while the list names agents (an Inbox from before them names none) or a machine is linked.
  const agentsRead = useInboxAgents();
  const agentsDrawn = agentsRead !== null || machineList.length > 0;
  const swarmOn = useSwarmSwitch();
  const swarms = useSwarmRows(props.agentRows, swarmOn && props.reviewOnly !== true);
  const swarmsClosed = sections.closed('swarms');
  const swarmsLabelId = useId();
  const swarmsBodyId = useId();
  /** The project a menu action ran on: once its row is gone (Archive all hid it), focus goes to Inbox, never the page. */
  const actedOn = useRef<string | null>(null);
  /** A project combined from its rename field: its row goes, and focus lands on the ⋯ of the project it went into. */
  const combinedInto = useRef<{ from: string; into: string } | null>(null);
  useLayoutEffect(() => {
    const combined = combinedInto.current;
    if (combined && !shown.some((p) => p.id === combined.from)) {
      combinedInto.current = null;
      asideRef.current?.querySelector<HTMLElement>(`[data-pmore="${combined.into}"]`)?.focus({ preventScroll: true });
    }
    const id = actedOn.current;
    if (!id || shown.some((p) => p.id === id)) return;
    actedOn.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) inboxRef.current?.focus({ preventScroll: true });
  });
  /**
   * The section that last held keyboard focus in this sidebar. A closed section's one row (the open pinned
   * thread, the project the list shows) goes when it stops being current (Escape closed the thread, Back left
   * the project): focus then moves to that section's header, never the page. Runs after Unpin's and Archive
   * all's own fallbacks, which move focus first. Agents keeps no row while closed: focus that was in it goes to its
   * header the same way.
   */
  const asideRef = useRef<HTMLElement>(null);
  const focusedIn = useRef<SidebarSection | null>(null);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      const target = event.target instanceof Element && asideRef.current?.contains(event.target) ? event.target : null;
      focusedIn.current = target?.closest('[data-pinned-section]') ? 'pinned' : target?.closest('[data-coordinator-group]') ? 'coordinators' : target?.closest('[data-swarms-section]') ? 'swarms' : target?.closest('[data-agents-section]') ? 'agents' : target?.closest('[data-tags-section]') ? 'tags' : target?.closest('.ib-projs') ? 'projects' : null;
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  useLayoutEffect(() => {
    const section = focusedIn.current;
    if (!section || !sections.closed(section)) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    focusedIn.current = null;
    asideRef.current?.querySelector<HTMLElement>(`[data-sidebar-section="${section}"]`)?.focus({ preventScroll: true });
  });
  const pick = (go: () => void) => () => {
    setOpenMobile(false);
    go();
  };
  /**
   * A phone's sheet (approval "inbox-phone-sidebar-sheet", Sheet 1): what narrows the list, in words, with Clear.
   * A project by the name its row has; a machine by its own name; an agent by its row's name. Nothing while the list
   * shows everything.
   */
  const showingOnly = ((): { kind: 'project' | 'machine' | 'agent' | 'tag'; name: string } | null => {
    if (!phone || props.page !== 'inbox') return null;
    if (props.projectId) {
      const name = shown.find((project) => project.id === props.projectId)?.name ?? props.projectNames?.get(props.projectId) ?? props.projects.find((project) => project.id === props.projectId)?.name;
      return name ? { kind: 'project', name } : null;
    }
    const machine = props.machineId ? machineList.find((m) => m.id === props.machineId) : undefined;
    if (machine) return { kind: 'machine', name: machine.name };
    if (props.agentFilter) return { kind: 'agent', name: props.agentFilter.name };
    const tag = props.tags?.tagId ? props.tags.tags.find((t) => t.id === props.tags?.tagId) : undefined;
    return tag ? { kind: 'tag', name: tag.name } : null;
  })();
  // Each section's heading sticks to the top of the one scroll while its own rows pass under it, on a phone and off it
  // (approval "inbox-sidebar-sticky-headings"); a heading pressed while stuck folds its section and stays where it was.
  const keepHeading = useStickyHeadings(projsRef);
  const fold = (section: SidebarSection) => {
    keepHeading(section);
    sections.toggle(section);
  };
  /** Each section is one block, so its heading sticks only while its own rows pass under it. */
  const sheetSection = (name: SidebarSection, children: ReactNode): ReactNode => (
    <div className="ib-sheet-sec" data-sheet-section={name}>
      {children}
    </div>
  );
  const drawn = drawnSidebarItems({
    board: Boolean(props.onBoard),
    grid: Boolean(props.onGrid),
    scheduled: Boolean(props.onScheduled),
    reviews: Boolean(props.onPulls),
    usage: Boolean(props.onAccounts),
    search: Boolean(props.onSearch),
    compose: Boolean(props.onCompose),
    help: Boolean(props.onFeedback),
    drafts: Boolean(props.onDrafts),
    artifacts: Boolean(props.onArtifacts),
    copyPrompt: props.connectPrompt !== false,
    agents: agentsDrawn,
    swarms: swarms.length > 0,
    tags: props.tags?.shown === true,
    phone,
    reviewOnly: props.reviewOnly === true,
    inboxWaits: props.inboxCount > 0,
  });
  const shows = (item: InboxSidebarItem) => drawn.has(item) && inboxSidebarShown(layout, item);
  // Hidden in Customize sidebar (the owner, 2026-11-09): the whole section goes, heading and all. Agents keep running.
  const agentsShown = shows('agents');
  const swarmsShown = shows('swarms');
  const tagsShown = shows('tags');
  const starredShown = shows('starred');
  const projectsShown = shows('projects');
  const menu = useSidebarMenu(asideRef, props.rememberSections !== false);
  const searchButton = (
    <button
      type="button"
      className="ib-sp-entry"
      data-open-search=""
      aria-haspopup="dialog"
      aria-keyshortcuts={searchKeys}
      onClick={(event) => {
        const opener = event.currentTarget;
        // On a phone the sheet closes first; the search sheet takes the screen.
        setOpenMobile(false);
        props.onSearch?.(opener);
      }}
    >
      <Icon name="search" />
      Search
      {/* ⌘K / Ctrl K (search/searchShortcut.ts); the button's aria-keyshortcuts names it, and `/`, for a screen reader. */}
      <ShortcutHint scope={inboxSearchShortcuts} action="openSearch" className="ib-kbd ib-sp-hint" />
    </button>
  );
  const compose = (event: MouseEvent<HTMLButtonElement>) => {
    const opener = event.currentTarget;
    setOpenMobile(false);
    props.onCompose?.(opener);
  };
  const composeButton = (
    <Tip content={withShortcut('New message', { scope: inboxAppShortcuts, action: 'compose' })}>
      <button type="button" className="ib-compose-btn" data-open-compose="" aria-label="New message" aria-keyshortcuts={composeKeys} aria-haspopup="dialog" onClick={compose}>
        <Icon name="compose" />
      </button>
    </Tip>
  );
  // On a computer the window strip carries Search and New message as plain icons while the sidebar is open (closed, the
  // list's header has its own); a phone's sheet keeps their rows.
  const headActs = !phone && !IN_DESKTOP;
  const searchIcon = (
    <Tip content={withShortcut('Search', { scope: inboxSearchShortcuts, action: 'openSearch' })}>
      <button type="button" className="ib-drail-btn" data-open-search="" aria-label="Search" aria-keyshortcuts={searchKeys} aria-haspopup="dialog" onClick={(event) => props.onSearch?.(event.currentTarget)}>
        <Icon name="search" />
      </button>
    </Tip>
  );
  const composeIcon = (
    <Tip content={withShortcut('New message', { scope: inboxAppShortcuts, action: 'compose' })}>
      <button type="button" className="ib-drail-btn" data-open-compose="" aria-label="New message" aria-keyshortcuts={composeKeys} aria-haspopup="dialog" onClick={compose}>
        <Icon name="compose" />
      </button>
    </Tip>
  );
  const helpShown = shows('help') && Boolean(props.onFeedback);
  const themeShown = shows('theme');
  const usageShown = shows('usage');
  /** One item's row. `list` is its stack as drawn: Search and New message share a row while side by side, as by default. */
  const itemRow = (item: InboxSidebarItem, list: readonly InboxSidebarItem[], at: number): ReactNode => {
    if (headActs && (item === 'search' || item === 'new-message')) return null;
    switch (item) {
      case 'search':
        return (
          <div className="ib-sp-entryrow">
            {searchButton}
            {list[at + 1] === 'new-message' && composeButton}
          </div>
        );
      case 'new-message':
        if (list[at - 1] === 'search') return null;
        // Apart from Search: a row of its own.
        return (
          <button type="button" className="ib-nav" data-open-compose="" aria-haspopup="dialog" aria-keyshortcuts={composeKeys} onClick={compose}>
            <Icon name="compose" />
            New message
          </button>
        );
      case 'inbox':
        return (
          <>
      {/* On the list it shows, Inbox refreshes it: ↻ on hover with "Refresh", one turn on a click. */}
      <div className="ib-inbox-entry">
      <Tip content="Refresh" when={() => inboxRefreshes}>
        <button
          ref={inboxRef}
          type="button"
          className={`ib-nav ib-nav-inbox${inboxOn ? ' ib-on' : ''}`}
          onClick={pick(props.onInbox)}
          aria-current={inboxOn ? 'page' : undefined}
          aria-describedby={inboxRefreshes ? refreshHintId : undefined}
          data-refreshes={inboxRefreshes ? '' : undefined}
          data-refreshing={spinOf(null) != null ? '' : undefined}
          data-inbox-nav=""
        >
          <span className="ib-nav-ics" aria-hidden="true">
            <Icon name="inbox" className="ib-ic-inbox" />
            <Icon key={spinOf(null) ?? 'rest'} name="refresh" className="ib-ic-refresh" />
          </span>
          Inbox
          {!firstRun && !props.onDecide && props.inboxCount > 0 && <span className="ib-n">{formatCount(props.inboxCount)}</span>}
        </button>
      </Tip>
      {!firstRun && props.onDecide && props.inboxCount > 0 && (
        <button type="button" className="ib-queue-count" data-decide-nav="" aria-haspopup="dialog"
          aria-label={`Open ${props.inboxCount} ${props.inboxCount === 1 ? 'decision' : 'decisions'}`}
          onClick={event => { setOpenMobile(false); props.onDecide?.(event.currentTarget); }}>
          {formatCount(props.inboxCount)}
        </button>
      )}
      </div>
      <span id={refreshHintId} hidden>
        Refresh the list
      </span>
          </>
        );
      case 'board':
        return (
        <button
          type="button"
          className={`ib-nav${props.page === 'board' ? ' ib-on' : ''}`}
          onClick={pick(() => props.onBoard?.())}
          aria-current={props.page === 'board' ? 'page' : undefined}
          data-board-nav=""
        >
          <Icon name="board" />
          Board
        </button>
        );
      case 'grid':
        return (
        <button type="button" className={`ib-nav${props.page === 'grid' ? ' ib-on' : ''}`} onClick={pick(() => props.onGrid?.())} aria-current={props.page === 'grid' ? 'page' : undefined} data-grid-nav="">
          <Icon name="grid" />
          Grid
        </button>
        );
      case 'scheduled':
        // Super threads on: their group (super/SuperSection.tsx, the routines in it) takes the Routines row's place.
        if (superOn) return <SuperSection rows={props.agentRows ?? NO_ROWS} pick={pick} phone={phone} toInbox={props.page !== 'inbox' ? props.onInbox : undefined} />;
        return <ScheduledNav on={props.page === 'scheduled'} onClick={pick(() => props.onScheduled?.())} />;
      case 'reviews':
        return (
        <button
          type="button"
          className={`ib-nav${props.page === 'reviews' || props.page === 'prs' ? ' ib-on' : ''}`}
          onClick={pick(() => props.onPulls?.())}
          aria-current={props.page === 'reviews' || props.page === 'prs' ? 'page' : undefined}
          data-pulls-nav=""
        >
          <Icon name="pullRequest" />
          Reviews
          {(props.pullsCount ?? 0) > 0 && (
            <span className="ib-n" aria-label={`${props.pullsCount} on you`}>
              {formatCount(props.pullsCount ?? 0)}
            </span>
          )}
        </button>
        );
      case 'artifacts':
        // Artifacts (approval "inbox-artifact-stars"): the wall of every thread's artifacts, pinned ones first.
        return (
        <button
          type="button"
          className={`ib-nav${props.page === 'artifacts' ? ' ib-on' : ''}`}
          onClick={pick(() => props.onArtifacts?.())}
          aria-current={props.page === 'artifacts' ? 'page' : undefined}
          data-artifacts-nav=""
        >
          <Icon name="artifacts" />
          Artifacts
        </button>
        );
      case 'drafts':
        // Only while there are drafts not sent.
        if ((props.draftsCount ?? 0) <= 0) return null;
        return (
        <button
          type="button"
          className={`ib-nav${props.page === 'drafts' ? ' ib-on' : ''}`}
          onClick={pick(() => props.onDrafts?.())}
          aria-current={props.page === 'drafts' ? 'page' : undefined}
          data-drafts-nav=""
        >
          <Icon name="doc" />
          Drafts
          <span className="ib-n">{formatCount(props.draftsCount ?? 0)}</span>
        </button>
        );
      case 'copy-prompt':
        return <ConnectAgentPill mcpCommand={props.mcpCommand ?? null} />;
      case 'usage':
        // Usage is the icon in the Settings bar below (components/UsageRing.tsx), not a row: hidden in Customize, it is gone.
        return null;
      case 'settings':
        // One bar (settingsBar.css), controls side by side, never one inside the other: the wide row opens Settings, then
        // Usage (components/UsageRing.tsx), "?" opens the Help menu (components/HelpMenu.tsx) and the last flips light and
        // dark. A phone's sheet draws the same row with 44 px targets.
        return (
          <div className="ib-setrow" data-bar="" data-keys={helpShown ? '' : undefined} data-theme={themeShown ? '' : undefined} data-sheet-foot={phone ? '' : undefined}>
            <Tip content="Settings" when={(el) => !el.querySelector('.ib-setrow-l')?.getClientRects().length}>
              <button
                type="button"
                className={`ib-nav${props.page === 'settings' ? ' ib-on' : ''}${helpShown && themeShown ? ' ib-has-keys' : ''}`}
                aria-label="Settings"
                onClick={pick(props.onSettings)}
                aria-current={props.page === 'settings' ? 'page' : undefined}
              >
                <Icon name="settings" />
                <span className="ib-setrow-l">Settings</span>
              </button>
            </Tip>
            {usageShown && <UsageRing threads={props.agentRows} on={props.page === 'accounts'} onOpen={pick(() => props.onAccounts?.())} />}
            {helpShown && (
              <HelpMenu
                phone={phone}
                version={props.version ?? 'dev'}
                whatsNew={whatsNewRelease(props.updated, props.version)}
                // The "What's new in X" notice's rule (Updates.tsx UpdateButton): this run updated, its notes were not looked
                // at yet, and no newer update is known.
                unread={Boolean(unseenUpdate) && !props.update}
                onWhatsNew={(version) => pick(() => props.onWhatsNew(version))()}
                onShortcuts={props.onShortcuts}
                onTour={props.onTour ? pick(props.onTour) : undefined}
                onFeedback={(tab) => pick(() => props.onFeedback?.(tab))()}
                // The foot's pill turns itself off a day after the first agent wrote; the Help menu keeps it, phone too.
                connect={props.connectPrompt !== false && !props.reviewOnly ? { mcpCommand: props.mcpCommand ?? null } : undefined}
              />
            )}
            {themeShown && <ThemeToggle />}
          </div>
        );
      default:
        return null;
    }
  };
  /** A stack's rows, each in a slot that names its item (the right-click menu's aim). */
  const stack = (list: readonly InboxSidebarItem[]) => {
    const drawnList = list.filter(shows);
    const heldAfter = props.footHeld ? list.findIndex((item) => item === 'inbox' || SETTINGS_ROWS.has(item)) : -1;
    const rows = drawnList.map((item, at) => {
      const row = itemRow(item, drawnList, at);
      return row === null ? null : (
        <div key={item} className="ib-side-item" data-sidebar-item={item} data-held={heldAfter >= 0 && list.indexOf(item) > heldAfter ? '' : undefined}>
          {row}
        </div>
      );
    });
    // Spaces (spaces/SpacesNav.tsx): a row of its own, only the `spaces` switch decides it. It keeps the place right under
    // Inbox's even while Inbox is not drawn (code review only, Customize), so the order never shifts.
    if (props.onSpaces && list.includes('inbox')) {
      rows.splice(list.slice(0, list.indexOf('inbox') + 1).filter(shows).length, 0, (
        <div key="spaces" className="ib-side-item">
          <SpacesNav on={props.page === 'spaces'} onClick={pick(props.onSpaces)} />
        </div>
      ));
    }
    return rows;
  };
  const bottom = layout.bottom.filter(shows);
  const brand = shows('logo') && (
    <div className="ib-brand" data-sidebar-item="logo">
      <TaterMark />
      {IN_DESKTOP ? (
        <b className="ib-brand-desk">Plannotator Desktop</b>
      ) : (
        <>
          <b>Plannotator</b>
          <span>Inbox</span>
        </>
      )}
    </div>
  );
  /** Starred's heading in a row of its own, as the other sections' are, so they all stick alike. */
  const sheetHeading = (heading: ReactNode): ReactNode => <div className="ib-secrow">{heading}</div>;
  // With coordinators enabled the two lists share a divider below the places. Otherwise keep Agents above Tags.
  // A keyed sibling keeps an in-progress rename mounted when the switch changes in another window.
  const agents = (
    <Fragment key="agents">
      {swarmsShown && (
        <SwarmsSection
          rows={swarms}
          current={props.page === 'inbox' ? (props.openThreadId ?? null) : null}
          closed={swarmsClosed}
          labelId={swarmsLabelId}
          bodyId={swarmsBodyId}
          onOpen={(row) => pick(() => props.onOpenPin?.(row))()}
          header={
            <SectionHeader section="swarms" id={swarmsLabelId} controls={swarmsBodyId} label="Swarms" iconNode={coordinators.on ? null : <SwarmGlyph size={16} />} open={!swarmsClosed} count={0} onToggle={() => fold('swarms')} />
          }
        />
      )}
      {agentsShown && (
        <AgentsSection
          machines={props.machines ?? NO_MACHINES}
          rows={props.agentRows ?? NO_ROWS}
          machineId={props.machineId ?? null}
          agentId={props.agentFilter?.id ?? null}
          page={props.page}
          closed={agentsClosed}
          onToggle={() => fold('agents')}
          labelId={agentsLabelId}
          bodyId={agentsBodyId}
          header={(icon, waitingCount) => (
            <SectionHeader
              section="agents"
              id={agentsLabelId}
              controls={agentsBodyId}
              label="Agents"
              iconNode={coordinators.on ? null : icon}
              open={!agentsClosed}
              count={waitingCount}
              onToggle={() => fold('agents')}
            />
          )}
          onMachine={props.onMachine}
          onMachineUpdate={props.onMachineUpdate}
          onAgentFilter={(agentId) => props.onAgentFilter?.(agentId)}
          onMessageAgent={(session, opener) => props.onMessageAgent?.(session, opener)}
          newMessage={props.onMessageAgent ? props.agentNewMessage : undefined}
          onAddAgent={(opener) => (props.onAddAgent ?? props.onCompose)?.(opener)}
          onAddMachine={props.onAddMachine}
          pick={pick}
          phone={phone}
          // The sheet stays open on a phone: the field is in it.
          onRename={props.onAgentRename}
          onStop={props.onAgentStop}
          // Delete asks in a dialog over the list: on a phone the sheet closes for it.
          onDelete={props.onAgentDelete && ((agent, machine) => pick(() => props.onAgentDelete?.(agent, machine))())}
          announce={props.announce}
          rememberFolds={props.rememberSections !== false}
        />
      )}
    </Fragment>
  );
  // The notices (Update, What's new, Can't check, Reload agents) are not items: they head the bottom area, under the
  // Connect agent pill when it leads it, as before.
  const noticesAfter = bottom[0] === 'copy-prompt' ? 1 : 0;
  return (
    <aside ref={asideRef} className="ib-side" aria-label="Inbox navigation" onContextMenu={menu.onContextMenu} onTouchStart={menu.onTouchStart}>
      {phone ? (
        // A phone's sheet: the mark, and a close button (the only way out at a width the sheet fills).
        <div className="ib-sheet-head">
          {brand}
          <button type="button" className="ib-sheet-close" aria-label="Close" data-sheet-close="" onClick={() => setOpenMobile(false)}>
            <Icon name="x" />
          </button>
        </div>
      ) : (
        brand
      )}
      {showingOnly && (
        <div className="ib-sheet-now" data-sheet-showing={showingOnly.kind}>
          <div className="ib-sheet-now-t">
            <span className="ib-sheet-now-l">Showing only</span>
            <span className="ib-sheet-now-n">
              {showingOnly.kind === 'agent' ? <GogglesMark /> : showingOnly.kind === 'tag' ? <TagIcon className="ib-ic" /> : <Icon name={showingOnly.kind === 'project' ? 'folder' : 'laptop'} />}
              <bdi dir="auto">{showingOnly.name}</bdi>
            </span>
          </div>
          <button type="button" className="ib-sheet-now-c" aria-label="Clear: show everything" data-sheet-clear="" onClick={pick(props.onInbox)}>
            Clear
          </button>
        </div>
      )}
      {headActs && shellState === 'expanded' && stripEnd && createPortal(
        <>
          {shows('search') && props.onSearch && searchIcon}
          {shows('new-message') && props.onCompose && composeIcon}
        </>,
        stripEnd,
      )}
      {!phone && stack(layout.top)}
      <div className="ib-sidescroll" ref={projsRef} data-more={moreProjects ? '' : undefined} data-held={props.footHeld || props.listHeld ? '' : undefined}>
        {/* The scroll's first pixel, taking no room: whether it has moved, for the lines under the header (stickyHeadings.ts). */}
        <div className="ib-sidescroll-top" data-scroll-top="" aria-hidden="true" />
        {/* A phone's sheet has one scroll: the places scroll with the sections. */}
        {phone && stack(layout.top)}
        {starredShown && pins.length > 0 && !starredAbove && sheetSection('pinned',
          <>
            {sheetHeading(
            <SectionHeader
              section="pinned"
              id={pinnedLabelId}
              controls={pinnedBodyId}
              label="Starred"
              icon="star"
              iconClass="ib-star-on"
              pop={starPop}
              open={!pinnedClosed}
              count={pinsWaiting}
              total={phone ? pins.length : undefined}
              onToggle={() => fold('pinned')}
            />,
            )}
            <section className="ib-pins" id={pinnedBodyId} aria-labelledby={pinnedLabelId} data-pinned-section="" data-closed={pinnedClosed ? '' : undefined}>
              {pins.map((row, index) => (pinnedClosed && !pinOn(row) ? null : (
                <PinnedRow
                  key={row.thread_id}
                  row={row}
                  project={props.projectNames?.get(row.project.id)}
                  on={pinOn(row)}
                  first={pinEnds(pins, index).first}
                  last={pinEnds(pins, index).last}
                  phone={phone}
                  onOpen={pick(() => props.onOpenPin?.(row))}
                  onAction={(action) => {
                    if (action === 'up' || action === 'down' || action === 'unpin') {
                      const rest = pins.map((p) => p.thread_id).filter((id) => id !== row.thread_id);
                      pinFocus.current = { id: row.thread_id, index, fallback: [...rest.slice(index), ...rest.slice(0, index).reverse()], until: Date.now() + 5000 };
                    }
                    // On a phone the sheet closes for Unpin and Copy link, so their toast is in view; a move keeps it open.
                    if (phone && (action === 'unpin' || action === 'copy-link')) setOpenMobile(false);
                    props.onPinAction?.(row, action);
                  }}
                />
              )))}
            </section>
          </>,
        )}
        {!coordinators.on && agents}
        {tagsShown && props.tags && sheetSection('tags',
          <TagsSection
            tags={props.tags.tags}
            waiting={props.tags.waiting}
            tagId={props.page === 'inbox' ? props.tags.tagId : null}
            closed={tagsClosed}
            onToggle={() => fold('tags')}
            labelId={tagsLabelId}
            bodyId={tagsBodyId}
            header={
              <SectionHeader
                section="tags"
                id={tagsLabelId}
                controls={tagsBodyId}
                label="Tags"
                iconNode={<TagIcon className="ib-ic" />}
                open={!tagsClosed}
                count={0}
                total={phone ? props.tags.tags.length : undefined}
                onToggle={() => fold('tags')}
              />
            }
            phone={phone}
            pick={pick}
            onOpen={props.tags.onOpen}
            onCreate={props.tags.onCreate}
            onRename={props.tags.onRename}
            onDelete={props.tags.onDelete}
            colours={props.tags.colours}
            activity={props.tags.activity}
            announce={props.announce}
          />,
        )}
        {projectsShown && !firstRun && sheetSection('projects',
        <>
        {/* Two controls side by side, never one inside the other: the header opens and closes, the icon changes the order. */}
        <div className="ib-secrow">
          <SectionHeader
            section="projects"
            id={projectsLabelId}
            controls={projectsBodyId}
            label={foldersLabel}
            icon={projectsClosed ? 'folder' : 'folderOpen'}
            open={!projectsClosed}
            count={0}
            total={phone && shown.length > 0 ? shown.length : undefined}
            onToggle={() => fold('projects')}
          />
          {!projectsClosed && shown.length > 1 && <ProjectSortToggle sort={projectSort} section={foldersLabel} announce={props.announce} />}
        </div>
        <div className="ib-projs" id={projectsBodyId} role="group" aria-labelledby={projectsLabelId} data-closed={projectsClosed ? '' : undefined} data-recent={projectSort === 'recent' ? '' : undefined}>
          {/* Closed: only the project the list shows, if any; never the empty notes. */}
          {shown.length === 0 ? (
            !projectsClosed && (
              <div className="ib-side-empty" data-projects-hidden="">
                {/* Projects whose threads were deleted rather than archived are not in Settings → Archived. */}
                {props.projects.some((project) => (project.archived ?? 0) > 0) ? 'Nothing open. Archived projects are in Settings → Archived.' : 'Nothing open.'}
              </div>
            )
          ) : (
            shown.map((project) => {
              const n = props.projectCounts.get(project.id) ?? 0;
              const on = props.page === 'inbox' && props.projectId === project.id;
              if (projectsClosed && !on) return null;
              if (!props.onProjectAction) {
                return (
                  <ProjectTip key={project.id} name={project.name} root={project.root}>
                    <button
                      type="button"
                      className={`ib-proj${n === 0 ? ' ib-proj-quiet' : ''}${on ? ' ib-on' : ''}`}
                      onClick={pick(() => props.onProject(project.id))}
                      aria-current={on ? 'page' : undefined}
                    >
                      <span className="ib-name" dir="auto">{project.name}</span>
                      {n > 0 && <span className="ib-n">{formatCount(n)}</span>}
                    </button>
                  </ProjectTip>
                );
              }
              return (
                <ProjectRow
                  key={project.id}
                  project={project}
                  count={n}
                  on={on}
                  held={project.listed === 0}
                  refreshes={on && props.refreshes === true}
                  refreshSpin={spinOf(project.id)}
                  readable={props.projectsReadable?.has(project.id) ?? false}
                  phone={phone}
                  onOpen={pick(() => props.onProject(project.id))}
                  onAction={(action) => {
                    actedOn.current = project.id;
                    // On a phone the navigation sheet closes, so the toast and the list are in view.
                    setOpenMobile(false);
                    props.onProjectAction?.(project.id, action);
                  }}
                  // The sheet stays open on a phone: the field is in it.
                  onRename={props.onProjectRename && editable(project) ? (name) => props.onProjectRename!(project.id, name) : undefined}
                  onPicture={props.onProjectPicture && editable(project) ? (pick) => props.onProjectPicture!(project.id, pick) : undefined}
                  newSession={
                    props.onProjectNewSession
                      ? (() => {
                          const machine = project.machine && project.machine !== props.machines?.self ? project.machine : null;
                          const machineView = machine ? props.machines?.linked.find((m) => m.id === machine) : undefined;
                          const asleep = machineView?.state === 'offline';
                          if (props.projectCanStart && !props.projectCanStart(project, machine, machineView?.launch, asleep)) return undefined;
                          const tip = newSessionTip(props.projectNames?.get(project.id) ?? project.name, machine ? (props.machines?.names.get(machine) ?? null) : null, asleep);
                          return {
                            tip,
                            onPress: () => {
                              setOpenMobile(false);
                              props.onProjectNewSession!(project.id, machine);
                            },
                          };
                        })()
                      : undefined
                  }
                  announce={props.announce}
                  // The project's own machine's projects only: combining never crosses machines.
                  others={editable(project) ? props.projects.filter((p) => p.id !== project.id && sameMachine(project, p)).map((p) => ({ ...p, name: props.projectNames?.get(p.id) ?? p.name })) : []}
                  onCombine={
                    props.onProjectCombine && editable(project)
                      ? async (into) => {
                          combinedInto.current = { from: project.id, into: into.id };
                          setOpenMobile(false);
                          // The name it will have: alone again, it loses a clash's parent.
                          const intoName = shortProjectNames([into]).get(into.id) ?? into.name;
                          const done = await props.onProjectCombine!({ from: project.id, into: into.id, intoName });
                          if (!done) combinedInto.current = null;
                          return done;
                        }
                      : undefined
                  }
                />
              );
            })
          )}
        </div>
        </>,
        )}
        {coordinators.on && (
          <CoordinatorNav
            wrap={pick}
            closed={coordinatorsClosed}
            labelId={coordinatorsLabelId}
            bodyId={coordinatorsBodyId}
            header={
              <SectionHeader
                section="coordinators"
                id={coordinatorsLabelId}
                controls={coordinatorsBodyId}
                label="Coordinators"
                open={!coordinatorsClosed}
                count={0}
                onToggle={() => fold('coordinators')}
              />
            }
          />
        )}
        {coordinators.on && agents}
      </div>
      <div className="ib-side-foot" data-held={props.footHeld ? '' : undefined}>
        {stack(bottom.slice(0, noticesAfter))}
        <UpdateButton
          update={props.update}
          restarting={props.restarting}
          updated={unseenUpdate}
          onPress={pick(props.onUpdate)}
          onWhatsNew={(version) => pick(() => props.onWhatsNew(version))()}
        />
        {!props.update && props.checkFailing && props.onCheckFailing && (
          <CheckFailingRow failing={props.checkFailing} onOpen={pick(props.onCheckFailing)} />
        )}
        {restartAgents.total > 0 && props.onRestartSessions && <RestartSessionsRow agents={restartAgents} onOpen={pick(props.onRestartSessions)} />}
        {stack(bottom.slice(noticesAfter))}
      </div>
      <SidebarMenu menu={menu} layout={layout} drawn={drawn} reviewOnly={props.reviewOnly === true} />
    </aside>
  );
}

/**
 * A section's header (owner's pick, direction C "The section is the folder"):
 * a quiet row with the section's icon (a pin; a folder, open while the
 * section is), its name, and a chevron that turns down while open. A click,
 * Enter or Space anywhere on it opens or closes the section; no shortcut.
 * Closed, Pinned shows how many pins wait on the person (the project rows'
 * count style); the chevron takes the count's place on hover, and on a phone
 * both show. Not navigation: the phone sheet stays open.
 */
function SectionHeader(props: {
  section: SidebarSection;
  id: string;
  controls: string;
  label: string;
  /** The section's icon, or `iconNode` (Agents' goggles, a mark of its own). */
  icon?: IconName;
  iconNode?: ReactNode;
  iconClass?: string;
  /** The section's star takes the little pop: a thread was starred just now. */
  pop?: boolean;
  open: boolean;
  count: number;
  /** A phone's sheet: how many rows the section holds, beside its name, and the waiting count in words. Absent: neither. */
  total?: number;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      id={props.id}
      className="ib-side-sec"
      aria-expanded={props.open}
      aria-controls={props.controls}
      data-sidebar-section={props.section}
      onClick={props.onToggle}
    >
      {props.iconNode ?? (props.icon && <Icon name={props.icon} className={[props.iconClass, props.pop ? 'ib-star-pop' : ''].filter(Boolean).join(' ') || undefined} />)}
      <span className="ib-side-sec-l">{props.label}</span>
      {props.total !== undefined && (
        <span className="ib-side-sec-c" data-section-total="">
          {formatCount(props.total)}
        </span>
      )}
      <span className="ib-side-sec-tail">
        {props.count > 0 && (
          <span className="ib-n">
            {formatCount(props.count)}
            {props.total !== undefined ? (
              <>
                {' waiting'}
                <span className="ib-sr"> on you</span>
              </>
            ) : (
              <span className="ib-sr"> waiting on you</span>
            )}
          </span>
        )}
        <Icon name="chevR" className="ib-side-sec-chev" />
      </span>
    </button>
  );
}

/** The order of Projects (projectSort.ts), in the sections' one sort toggle. */
function ProjectSortToggle({ sort, section, announce }: { sort: ProjectSort; section: string; announce?: (text: string) => void }) {
  const control = projectSortControl(sort, section);
  return <SectionSortToggle control={control} onPress={() => setProjectSort(control.next)} announce={announce} data={{ 'data-projects-sort': sort }} />;
}

/**
 * "Reload Claude Code N" (owner approval "restart-warning"), generalized to
 * every runtime (owner approval "reload-hosts"): the sessions still on the
 * Plannotator from before an update. One runtime names itself ("Reload Pi",
 * "Restart Oh My Pi"); more than one reads "Reload agents". Claude Code
 * sessions whose plugin on disk is behind count too (`update_first`): the
 * Settings → Agents it opens leads with the update command. A real button
 * named by its words and count; what it does is in its description. Opens
 * Settings → Agents, which lists them.
 */
function RestartSessionsRow({ agents, onOpen }: { agents: InboxRestartAgents; onOpen: () => void }) {
  return (
    <button type="button" className="ib-nav ib-quiet ib-rw-restart" data-restart-sidebar={agents.total} data-restart-update={agents.update_first || undefined} onClick={onOpen}>
      <Icon name="refresh" />
      <span className="ib-rw-label">{restartAgentsLabel(agents)}</span>
      <span className="ib-n">{formatCount(agents.total)}</span>
      <span className="ib-sr">. {restartAgentsDescription(agents)}</span>
    </button>
  );
}

// The pill itself lives in parts/ConnectAgentPill.tsx (Settings -> Agents draws it too); its timings stay importable here.
export { CONNECT_COPIED_MS, CONNECT_COPY_FAILED_MS, CONNECT_COPIED_ANNOUNCEMENT, CONNECT_COPY_FAILED_ANNOUNCEMENT } from '../parts/ConnectAgentPill';

/**
 * Light or dark in one click, at the far right of the Settings row. It writes
 * an explicit choice, the opposite of what is on screen (Settings' Theme row
 * goes back to matching the system). A click here never opens Settings and
 * never closes the phone sheet or the peek.
 */
function ThemeToggle() {
  const { shown, flip } = useInboxTheme();
  const next = shown === 'dark' ? 'light' : 'dark';
  const label = `Switch to ${next} mode`;
  return (
    <Tip content={label}>
      <button type="button" className="ib-theme-tg" aria-label={label} data-theme-toggle={shown} onClick={flip}>
        <Icon name={next === 'light' ? 'sun' : 'moon'} />
      </button>
    </Tip>
  );
}
