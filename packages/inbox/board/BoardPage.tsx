import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBoardProjectNames } from './useBoardProjectNames';
import { INBOX_CARD_LIVE_COLUMNS, inboxCardMarkRef, type InboxBoardColumn, type InboxCardMark, type InboxCardWire, type InboxListRow, type InboxInitiative } from '@plannotator/core/inbox-types';
import { InboxHeldError, inboxApi, type CardsModel, type ComposeSessionsModel, type ProjectFolder } from '../api';
import { errorToast } from '../toastError';
import type { MachinesModel } from '../machines';
import { formatCount } from '../format';
import { DroppedList, PhoneBoard } from './PhoneBoard';
import { useBoardSelect } from './useBoardSelect';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { SidebarTrigger } from '../shell/sidebar';
import { pageInFront } from '../sound';
import { useComposeSessions } from '../compose/useComposeSessions';
import { hostLabel } from '../compose/model';
import { CardMenu } from './CardMenu';
import type { InboxToastModel } from '../components/Toast';
import { shortcutAria } from '../shortcuts/hint';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { isGridKey, laneStep, type GridKey } from '../gridMove';
import { inboxBoardShortcuts } from '../shortcuts/grid.shortcuts';
import { isComposingKey, keyTarget, modalOpen } from '../shortcuts/guards';
import { inboxListShortcuts } from '../shortcuts/list.shortcuts';
import { OnceButton } from './OnceButton';
import { runCardTry } from './cardTry';
import { useCardMarks } from './useCardMarks';
import { BoardCard, type CardCommon } from './BoardCard';
import { BoardList, LayoutSwitch } from './BoardList';
import { useBoardLayout } from './boardLayout';
import { NewCardDialog, type NewCardInput } from './NewCardDialog';
import { BoardIntro, useCopyBoardPrompt } from './BoardIntro';
import { TidyMenu, type TidyController } from '../components/Tidy';
import { BoardFilter, BoardFilterTokens, initiativeLabel } from './BoardFilter';
import { InitiativesDialog } from './InitiativesDialog';
import { restoreInitiatives } from './initiativeUndo';
import type { TagsAcross } from '../tagsAcross';
import { OpenedCard } from './OpenedCard';
import { farMachine, NO_LOOKS, NO_MACHINES, useMachineSessions } from './farCards';
import { Lanes } from './BoardLanes';
import { BoardColumnsContext, useBoardColumns } from './boardColumns';
import { isFirstOfState } from './boardColumnsModel';
import { EditColumnsDialog, type ColumnsUndo } from './EditColumnsDialog';
import {
  boardCounts,
  boardProjects,
  cardsInInitiative,
  cardsInProject,
  initiativeCounts,
  initiativeDeletedToast,
  liveInitiatives,
  newCardInitiative,
  inDoneLane,
  BOARD_FILTER_ROW_BELOW, BOARD_HEAD_COMPACT_BELOW,
  cardMenuToast,
  cardMessageBody,
  cardUndoStillApplies,
  messageKey,
  cardOwnerName,
  moveSaid,
  unseenDrops,
  boardTags,
  cardInitiatives,
  type BoardMove,
  type BoardView,
} from './model';
import { priorityControl } from './cardPriority';
import { applyNewCardPriority } from './newCardPriority';
import { newUuid } from '../uuid';
import { noteOneTimeDialogShown } from '../snoozeIntro';

export type { BoardMove } from './model';

export interface BoardPageProps {
  view: BoardView;
  /** This computer's `plannotator` (settings `mcp_command`): the Board prompt names it. */
  mcpCommand: readonly string[] | null;
  /** Ask for the first-visit dialog (once per machine; never over the tailnet). False: never ask (tests, the tour). */
  claimIntro?: boolean;
  model: CardsModel | null;
  error: string | null;
  /** The person's look when this visit began: cards an agent wrote to after it are bold. */
  visitLook: number | null;
  /** Each linked machine's look, by its id: that machine's cards are bold by it. */
  machineLooks?: Readonly<Record<string, number | null>>;
  /** Cards the person opened or moved this visit: no longer bold. */
  handled: ReadonlySet<string>;
  /** Every project the cards can be in, linked machines' too (the merged list's): their names, the filter, the opened card. */
  projects: readonly ProjectFolder[];
  /** Projects a New card can go in (this Inbox's own). Absent: `projects`. */
  homeProjects?: readonly ProjectFolder[];
  /** The linked machines (machines.ts): a project of one reads "web · Mac-mini", and a write held for one says so. Absent: none linked. */
  machines?: MachinesModel;
  /** Where a New card goes unless the person picks another. */
  defaultProject: string | null;
  home: string | null;
  phone: boolean;
  /** The opened card (`#board&card=crd_…`), or null. */
  openCard: string | null;
  onOpenCard: (id: string | null) => void;
  /** A thread's list row (its subject, state and delivery), or null when the list does not hold it. */
  rowOf: (threadId: string) => InboxListRow | null;
  onView: (view: BoardView) => void;
  /** `held`: the move waits for an asleep linked machine, and the window's clock toast says so. */
  onMove: (card: InboxCardWire, move: BoardMove) => Promise<InboxCardWire | 'held' | null>;
  /** A card (or select mode's several, taken in one update) was made or edited here: read the cards again (the stream does too). */
  onChanged: (card?: InboxCardWire | readonly InboxCardWire[]) => void;
  /** The person looked at these agents' drops ("Got it", or the Cancelled page while it is in front): only those are marked seen. */
  onSeeDrops: (ids: readonly string[]) => void;
  /** A thread of the opened card opens in the Inbox view, with a way back to the card. */
  onOpenThread: (card: InboxCardWire, threadId: string) => void;
  /** Create thread (an opened card with no thread): compose to `session` (the card's agent, else a live session in its project), linked to the card on Send. */
  onCreateThread: (card: InboxCardWire, session: string | null, opener: HTMLElement) => void;
  /** Read the lane cards' marks (their linked PR's or issue's state). False until the settings are read (and in tests that do not serve them). */
  marks?: boolean;
  /** Tidy (2026-10-28): the header's ⋮ menu (Tidy, Refresh). Absent: no menu. */
  tidy?: TidyController;
  /**
   * The project the Board shows (`#board&project=prj_…`, the list's own key), or null for every card.
   * Lanes, counts, Done, Cancelled and the agents' drops all follow it.
   */
  project?: string | null;
  onProject?: (project: string | null) => void;
  /**
   * The initiative the Board shows (`#board&initiative=ini_…`, or `none` for the cards in none), with the
   * project filter: one filter, two parts (approval "board-initiatives"). Null: every initiative.
   */
  initiative?: string | null;
  onInitiative?: (initiative: string | null) => void;
  /** Show all: both parts of the filter cleared in one step (one history entry). Absent: each part's own. */
  onClearFilter?: () => void;
  /**
   * The window's one toast, with its Undo (`Z`), or null to take it down. Shown only when a card leaves
   * the lanes from its right-click menu (`cardMenuToast`). Absent: no toast, the live region alone.
   */
  onToast?: (toast: Omit<InboxToastModel, 'id'> | null) => void;
  /**
   * The tags as the sidebar has them, one per name across the linked machines, with its rename, delete and Undo on each
   * (tagsAcross.ts). Absent: this Inbox's initiatives alone.
   */
  tagsAcross?: TagsAcross | null;
}

export function BoardPage(props: BoardPageProps) {
  const { model, view, phone } = props;
  const [layout, setLayout] = useBoardLayout();
  const listed = layout === 'list' && view === 'lanes' && !phone;
  const allCards = model?.cards ?? [];
  /** The cards as the window has them now: a toast's Undo, run later, checks the card against them. */
  const cardsRef = useRef(allCards);
  cardsRef.current = allCards;
  const project = props.project ?? null;
  const initiative = props.initiative ?? null;
  // Filtered to a project and/or an initiative: everything below reads only those cards (the opened card is found among all).
  const projectCards = cardsInProject(allCards, project);
  const machineNames = props.machines?.names ?? NO_MACHINES;
  const names = useBoardProjectNames(props.projects, machineNames);
  const homeProjects = props.homeProjects ?? props.projects;
  const offered = boardProjects(allCards, props.projects, project);
  const projectName = project ? (names.get(project) ?? null) : null;
  // A card names its project while the Board spans projects and none is picked, the Project button's own rule
  // (owner, 2026-11-05): on a row of its own above the title, with the marks and the age.
  // A linked machine's card always names its project, with that machine (the quiet " · Mac-mini" of a list row).
  const cardsShowProject = project === null && (offered.length > 1 || allCards.some((c) => farMachine(c) !== null));
  const across = props.tagsAcross ?? null;
  const initiatives = useMemo(() => boardTags(across, liveInitiatives(model?.initiatives)), [across, model?.initiatives]);
  const cards = cardsInInitiative(projectCards, initiative, initiatives, props.projects);
  const initiativeName = initiativeLabel(initiatives, initiative);
  const counts = boardCounts(cards);
  const drops = unseenDrops(cards);
  const [creating, setCreating] = useState<null | 'backlog' | 'send'>(null);
  // The person's columns (boardColumns.tsx): the five until they change them in Edit columns.
  const columns = useBoardColumns(model?.board_columns);
  const [editingColumns, setEditingColumns] = useState(false);
  /** The Tags dialog (the filter's New tag… or Edit tags…). */
  const [managing, setManaging] = useState<null | 'new' | 'edit'>(null);
  const [intro, setIntro] = useState(false);
  const claimed = useRef(false);
  useEffect(() => {
    if (claimed.current || props.claimIntro === false) return;
    claimed.current = true;
    inboxApi
      .claimBoardIntro()
      .then((answer) => {
        if (!answer.show) return;
        // Another one-time dialog this load: no Snooze announcement on it (snoozeIntro.ts).
        noteOneTimeDialogShown();
        setIntro(true);
      })
      .catch(() => {});
  }, [props.claimIntro]);
  const promptCopy = useCopyBoardPrompt(props.mcpCommand);
  const [sendingCard, setSendingCard] = useState<InboxCardWire | null>(null);
  const [said, setSaid] = useState('');
  const [failed, setFailed] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // Cards on the lanes (Backlog, and Done's last week, too): none is the empty Board's line.
  const onLanes = (card: InboxCardWire) => INBOX_CARD_LIVE_COLUMNS.includes(card.column) || inDoneLane(card, now);
  const liveCount = cards.filter(onLanes).length;
  // The filter's counts: the cards on the lanes of the picked project, per initiative (and in none).
  const filterCounts = initiativeCounts(projectCards.filter(onLanes), initiatives, props.projects);
  /** Put a card in an initiative (or none): the card menu's Initiative and the opened card's. */
  const setInitiative = async (card: InboxCardWire, next: string | null) => {
    setFailed(null);
    const machine = farMachine(card);
    try {
      const value = !across ? next : machine ? across.there(next, machine) : await across.here(next);
      const { card: changed } = await inboxApi.setCardInitiative(card.id, value);
      props.onChanged(changed);
      const name = next ? (initiatives.find((i) => i.id === next)?.name ?? 'the tag') : null;
      setSaid(name ? `“${card.title}” is in ${name} now.` : `“${card.title}” has no tag now.`);
    } catch (cause) {
      if (!heldSaid(cause)) setFailed(`“${card.title}” did not change. Try again.`);
    }
  };
  const priority = priorityControl(props.machines, props.onMove, (card) => setFailed(`“${card.title}” did not change. Try again.`));
  /** A write held for an asleep linked machine is not a failure: the window's clock toast says it waits. */
  const heldSaid = (cause: unknown): boolean => {
    if (!(cause instanceof InboxHeldError)) return false;
    props.onToast?.(errorToast(cause, ''));
    return true;
  };
  const { model: sessions } = useComposeSessions(true);
  const live = sessions ? sessions.projects.flatMap((g) => g.sessions) : null;
  const open = props.openCard ? (allCards.find((c) => c.id === props.openCard) ?? null) : null;
  // A linked machine's card talks to that machine's agents: its live sessions, read through the forward while its
  // card is open or being sent, as compose reads them.
  const sessionsMachine = (sendingCard ? farMachine(sendingCard) : null) ?? (open ? farMachine(open) : null);
  const farSessions = useMachineSessions(sessionsMachine);
  const sessionsOf = (card: InboxCardWire): ComposeSessionsModel | null => {
    const machine = farMachine(card);
    if (!machine) return sessions;
    return farSessions?.machine === machine ? farSessions.model : null;
  };
  const projectOf = (card: InboxCardWire) => props.projects.find((p) => p.id === card.project_id) ?? null;

  // When the opened card closes, focus that the panel took with it goes back to the card, in whatever
  // lane it now sits (a move from its menu included), else to the Board's heading; never the page.
  const lastOpen = useRef<string | null>(null);
  useLayoutEffect(() => {
    const was = lastOpen.current;
    lastOpen.current = props.openCard;
    // The menu's Drop… was for the card that just closed (or was replaced): opening it again later is a plain open.
    if (was && was !== props.openCard) setDropAsk((ask) => (ask?.id === was ? null : ask));
    if (!was || props.openCard) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const heading = document.getElementById(titleId);
    const root = heading?.closest('.ib-bpage') ?? document;
    const button = root.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(was)}"] [data-card-open]`);
    (button ?? heading)?.focus();
  }, [props.openCard]);

  /**
   * Move a card. `fromMenu`: the right-click menu asked (or a Drop… it started): a card that leaves the
   * lanes says so in the window's toast, with Undo (`cardMenuToast`); any other move only in the live region.
   */
  /**
   * Move a card to one of the person's columns: its state through the person's own move when it differs, then (this
   * Inbox's card, in a column that is not the first of its state) the column. A linked computer's card takes the state.
   */
  const moveToLane = async (card: InboxCardWire, id: string, fromMenu = false) => {
    const lane = columns.layout.columns.find((c) => c.id === id);
    if (!lane) return;
    const own = farMachine(card) === null;
    const moves = card.column !== lane.counts_as;
    // Where the card shows now: its Undo puts it back there, not only in its state.
    const from = own ? columns.layout.laneOf(card)?.id : undefined;
    const moved = moves ? await move(card, { op: 'move', column: lane.counts_as }, fromMenu, lane.name, from) : card;
    if (!moved || !own || (moves && isFirstOfState(columns.layout.columns, lane.id))) return;
    placeSaid(card, lane, await columns.place([moved.id], lane.id), moves);
  };
  /** After a place, the line says where the card is (a move already named `lane`): there, the first column left (deleted elsewhere), or, the column refusing it, the first of its state. */
  const placeSaid = (card: InboxCardWire, lane: InboxBoardColumn, placed: InboxBoardColumn | null, moves: boolean) => {
    if (placed?.id === lane.id) return moves || setSaid(`Moved “${card.title}” to ${lane.name}.`);
    if (placed) return setSaid(`${lane.name} is gone, so “${card.title}” moved to ${placed.name}.`);
    if (!moves) return setFailed(`“${card.title}” did not move. Try again.`);
    setFailed(`“${card.title}” moved to ${columns.layout.columns.find((c) => c.counts_as === lane.counts_as)?.name ?? lane.name}, not ${lane.name}. Try again.`);
  };
  const move = async (card: InboxCardWire, change: BoardMove, fromMenu = false, name?: string, from?: string): Promise<InboxCardWire | null> => {
    setFailed(null);
    const moved = await props.onMove(card, change);
    if (moved === 'held') return null;
    if (!moved) {
      setFailed(`“${card.title}” did not move. Try again.`);
      return null;
    }
    const toast = fromMenu && props.onToast ? cardMenuToast(card, moved) : null;
    if (toast) {
      // The toast's live region says it, with how to undo it: the Board's own stays quiet.
      props.onToast!({ icon: 'check', lead: toast.lead, detail: toast.detail, onUndo: () => void undoMove(moved, toast.undo, from) });
    } else {
      // The person's column name: the one asked for, else the first of the new state (where a move lands it).
      setSaid(moveSaid(card, moved, name ?? columns.layout.columns.find((c) => c.counts_as === moved.column)?.name));
    }
    return moved;
  };
  /**
   * The Initiatives dialog closed with its Undo still up: the window's toast takes it over, so Done never loses it.
   * Every restore is tried (`restoreInitiatives`); a failed save offers Undo again, a name taken since only says so.
   */
  const undoableInitiatives = (deleted: readonly InboxInitiative[]) => {
    props.onToast?.({ icon: 'check', ...initiativeDeletedToast(deleted), onUndo: () => void undoInitiatives(deleted) });
  };
  const undoInitiatives = async (deleted: readonly InboxInitiative[]) => {
    props.onToast?.(null);
    const { left, line } = await (across ? across.restore(deleted) : restoreInitiatives(deleted));
    if (line) props.onToast?.({ icon: 'warn', wrap: true, lead: line, ...(left.length > 0 ? { onUndo: () => void undoInitiatives(left) } : {}) });
    props.onChanged();
  };
  /**
   * The toast's Undo (or `Z`): the move back through the same route, then focus on the card where it is now.
   * A card moved on since (by an agent, or by the person elsewhere) is left where it is: nothing is sent.
   */
  const undoMove = async (moved: InboxCardWire, change: BoardMove, from?: string) => {
    if (!cardUndoStillApplies(moved, cardsRef.current.find((c) => c.id === moved.id) ?? null)) {
      props.onToast?.({ icon: 'warn', lead: 'It has moved since', detail: `“${moved.title}”` });
      return;
    }
    props.onToast?.(null);
    // Back in the column it was in (a second column of its state): the move lands it in the first, the place says where it is.
    const lane = from && !isFirstOfState(columns.layout.columns, from) ? columns.layout.columns.find((c) => c.id === from) : undefined;
    const back = await move(moved, change, false, lane?.name);
    if (!back) return;
    if (lane) placeSaid(back, lane, await columns.place([back.id], lane.id), true);
    // Two frames: the cards read again, then the lanes draw the card in its place.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => pageRef.current?.querySelector<HTMLElement>(`.ib-bcard[data-card-id="${CSS.escape(back.id)}"] [data-card-open]`)?.focus()),
    );
  };
  /** Edit columns' Undo, closed (the window's toast): the toast goes first, so a second click cannot send the old columns again. */
  const undoColumns = async (undo: ColumnsUndo) => {
    props.onToast?.(null);
    if (!(await columns.save(undo.back))) props.onToast?.({ icon: 'warn', lead: 'The columns did not change', detail: '', onUndo: () => void undoColumns(undo) });
  };
  /** The card whose right-click menu is open (its muted fill). */
  const [menuId, setMenuId] = useState<string | null>(null);
  /** Drop… from a card's right-click menu: the opened card's reason field opens, focused (a new number each time). */
  const [dropAsk, setDropAsk] = useState<{ id: string; n: number } | null>(null);
  const menuKeys = shortcutAria({ scope: inboxListShortcuts, action: 'rowMenu' });

  // A New card dialog makes one card, whatever its retries. Each try that makes it has its own key and
  // its own content; when a try's answer is lost, the next try first replays that try exactly (its key,
  // its words), which answers the card it made (or makes it now), and then brings the card to what the
  // dialog says now (title, notes, added links, Backlog). So editing the title after a lost
  // answer never reuses a key with other words (`idempotency_key_reused`) and never makes a second card.
  const dialogKey = useRef('');
  /** The card a New card dialog already made (a retry reconciles and sends that one, never a second). */
  const dialogCard = useRef<InboxCardWire | null>(null);
  const unconfirmedPriority = useRef<string | null>(null);
  /** The try that makes the card, while its answer is not known: replayed as it was. */
  const madeTry = useRef<{ input: NewCardInput; target: string; key: string; run: () => Promise<InboxCardWire> } | null>(null);
  /** The inputs the card was last brought to (what the made card already holds). */
  const madeFrom = useRef<{ input: NewCardInput; target: string } | null>(null);
  /** The message that sends the dialog's card, as first tried: a retry sends the same words, so never twice. */
  const sendTry = useRef<{ session: string; body: string } | null>(null);
  const resetDialog = () => {
    dialogKey.current = newUuid();
    dialogCard.current = null;
    unconfirmedPriority.current = null;
    madeTry.current = null;
    madeFrom.current = null;
    sendTry.current = null;
  };
  const openCreate = (mode: 'backlog' | 'send') => {
    resetDialog();
    setCreating(mode);
  };
  const openSend = (card: InboxCardWire) => {
    resetDialog();
    setSendingCard(card);
  };

  /** Give a card to an agent: a new thread to it (the notes the message, naming the card), then the card is sent. */
  const sendCardTo = async (card: InboxCardWire, to: NonNullable<NewCardInput["to"]>, key: string): Promise<InboxCardWire> => {
    if (!sendTry.current || sendTry.current.session !== to.session) sendTry.current = { session: to.session, body: cardMessageBody(card.title, card.notes, card.id) };
    const body = sendTry.current.body;
    // A linked machine's card goes to an agent there, through that machine's Inbox.
    const started = await inboxApi.startThread({ to: { host: to.host, session: to.session }, body, idempotency_key: messageKey(key, to.session, body) }, farMachine(card));
    return (await inboxApi.editCard(card.id, { op: 'send', thread_id: started.thread_id })).card;
  };

  /** Where a dialog's card lives: its project, or (a folder with no project yet) the session the thread makes it in. */
  const targetOf = (input: NewCardInput): string =>
    input.mode === 'send' && input.to ? (input.to.project.id ? `project:${input.to.project.id}` : `session:${input.to.session}`) : `project:${input.project ?? ''}`;

  /** One try at making the dialog's card, with its own key and these words; replayable as it is. */
  const makeTry = (input: NewCardInput): { key: string; run: () => Promise<InboxCardWire> } => {
    const key = newUuid();
    const column = 'backlog' as const;
    if (input.mode === 'send' && input.to && !input.to.project.id) {
      // A folder the Inbox has not seen has no project yet: the thread makes it, and the card is
      // made and sent in one step with it (checked by the server before anything is written).
      const to = input.to;
      const body = cardMessageBody(input.title, input.notes, null);
      return {
        key,
        run: async () => {
          const started = await inboxApi.startThread({ to: { host: to.host, session: to.session }, body, idempotency_key: messageKey(key, to.session, body) });
          return (
            await inboxApi.createCard({ title: input.title, notes: input.notes, refs: input.refs, thread_id: started.thread_id, idempotency_key: key, initiative: input.initiative })
          ).card;
        },
      };
    }
    const project = input.mode === 'send' && input.to ? input.to.project.id : input.project;
    return {
      key,
      run: async () => (await inboxApi.createCard({ project, title: input.title, notes: input.notes, refs: input.refs, column, idempotency_key: key, initiative: input.initiative })).card,
    };
  };

  const setDialogPriority = async (card: InboxCardWire, priority: NewCardInput['priority']) => {
    const unconfirmed = unconfirmedPriority.current === card.id;
    unconfirmedPriority.current = card.id;
    const updated = await applyNewCardPriority(card, priority, unconfirmed);
    unconfirmedPriority.current = null;
    return updated;
  };

  /** The dialog's card, made once and brought to what the dialog says now. */
  const dialogCardFor = async (input: NewCardInput): Promise<InboxCardWire> => {
    const target = targetOf(input);
    let card = dialogCard.current;
    if (!card && madeTry.current) {
      const before = madeTry.current;
      if (before.target !== target && before.target.startsWith('project:') && target.startsWith('project:')) {
        // The answer was lost and the person chose another project: look for the card that try made
        // (by its key) instead of replaying it, so a try that never reached the server is not made in
        // the old project only to be dropped there.
        const { cards: all } = await inboxApi.cards();
        card = all.find((c) => c.idempotency_key === before.key) ?? null;
      } else {
        // The last try's answer was lost: replay it as it was (refused, it is forgotten: cardTry.ts).
        card = await runCardTry(madeTry, before.run);
      }
      dialogCard.current = card;
      madeFrom.current = card ? { input: before.input, target: before.target } : null;
      madeTry.current = null;
    }
    if (card && madeFrom.current && madeFrom.current.target !== target) {
      // Made in another project (or for another session's new folder): the person moved it, so that
      // card goes (their own drop, kept in Dropped) and this try makes it where they chose now. The
      // card is read first: a drop whose answer was lost has landed, and dropping it again is refused.
      // A drop that fails stops here (the retry drops it), so two live cards never stand.
      const now = (await inboxApi.card(card.id)).card;
      if (now.column !== 'dropped') await inboxApi.moveCard(card.id, { op: 'drop', reason: 'Made again in another project' });
      card = null;
      dialogCard.current = null;
      madeFrom.current = null;
    }
    if (!card) {
      madeTry.current = { input, target, ...makeTry(input) };
      card = await runCardTry(madeTry, madeTry.current.run);
      dialogCard.current = card;
      madeFrom.current = { input, target };
      madeTry.current = null;
      return setDialogPriority(card, input.priority).then((next) => (dialogCard.current = next));
    }
    const was = madeFrom.current?.input;
    if (card.title !== input.title || (card.notes ?? null) !== (input.notes ?? null)) {
      card = (await inboxApi.editCard(card.id, { op: 'edit', title: input.title, notes: input.notes })).card;
    }
    for (const ref of input.refs) if (!was || !was.refs.includes(ref)) card = (await inboxApi.editCard(card.id, { op: 'link', ref })).card;
    if ((card.initiative ?? null) !== input.initiative) card = (await inboxApi.setCardInitiative(card.id, input.initiative)).card;
    // A card the dialog made but has not sent yet stays in Backlog (a send moves it to Todo).
    if (!card.sent && card.column !== 'backlog') card = (await inboxApi.moveCard(card.id, { op: 'move', column: 'backlog' })).card;
    dialogCard.current = card = await setDialogPriority(card, input.priority);
    madeFrom.current = { input, target };
    return card;
  };

  /**
   * Make a card from New card: Backlog in a project, or sent to an agent
   * (Todo). Sending makes the card first (Backlog, in the session's project)
   * and names it in the message, so the agent never gets "it is yours now"
   * for a card that does not exist; a retry reuses the card and the key.
   */
  const create = async (input: NewCardInput): Promise<string | null> => {
    const key = dialogKey.current || newUuid();
    dialogKey.current = key;
    try {
      const card = await dialogCardFor(across ? { ...input, initiative: await across.here(input.initiative) } : input);
      // Made in another project than the Board shows: the card is not on screen, so the words say where it went.
      const elsewhere = project && card.project_id !== project ? ` in ${names.get(card.project_id) ?? 'another project'}` : '';
      if (input.mode === 'send' && input.to) {
        const sent = card.sent ? card : await sendCardTo(card, input.to, key);
        props.onChanged(sent);
        setSaid(`Sent “${input.title}” to ${hostLabel(input.to.host, input.to.runtime)}${elsewhere}.`);
      } else {
        props.onChanged(card);
        setSaid(`Added “${input.title}” to Backlog${elsewhere}.`);
      }
      setCreating(null);
      resetDialog();
      return null;
    } catch (cause) {
      if (dialogCard.current) props.onChanged(dialogCard.current);
      return cause instanceof Error ? cause.message : 'The card was not made. Try again.';
    }
  };

  /** Send a card nobody was asked about: a new thread to the agent (its notes the message), then the card is sent. */
  const sendExisting = async (card: InboxCardWire, input: NewCardInput): Promise<string | null> => {
    if (!input.to) return 'Choose an agent to send it to.';
    const key = dialogKey.current || newUuid();
    dialogKey.current = key;
    try {
      const next = await sendCardTo(card, input.to, key);
      props.onChanged(next);
      setSendingCard(null);
      setSaid(`Sent “${card.title}” to ${hostLabel(input.to.host, input.to.runtime)}.`);
      return null;
    } catch (cause) {
      return cause instanceof Error ? cause.message : 'Nothing was sent. Try again.';
    }
  };

  // The lane marks: the state of each card's linked PR or issue, for the cards on screen only.
  const pageRef = useRef<HTMLElement | null>(null);
  // Arrow keys between the cards (approval "inbox-keyboard-keys-2026-11-07", item 6; gridMove.ts), only while a card's
  // button has focus: ↑ ↓ within its lane, ← → the nearest card in the lane beside, Home End the lane's ends. Enter
  // opens and Shift+F10 opens its menu, as before.
  const cardKey = {
    when: (event: KeyboardEvent) => {
      if (event.defaultPrevented || isComposingKey(event) || modalOpen() || !isGridKey(event.key)) return false;
      const target = keyTarget(event);
      return !!target && !!pageRef.current?.querySelector('.ib-bmain')?.contains(target) && target.matches('.ib-bcard[data-card-id] button[data-card-open]');
    },
    handle: (event: KeyboardEvent) => {
      const main = pageRef.current?.querySelector('.ib-bmain');
      const target = keyTarget(event);
      if (!main || !target) return;
      // The lists on screen that hold cards (the lanes, the Done or Cancelled list, a phone's groups), in order.
      const shown = (el: Element) => el.getClientRects().length > 0;
      const lists = [...main.querySelectorAll<HTMLElement>('[data-lane], .ib-blist, [data-board-list]')].filter(shown);
      const buttons = lists.map((list) => [...list.querySelectorAll<HTMLElement>('.ib-bcard[data-card-id] button[data-card-open]')].filter(shown));
      const lane = buttons.findIndex((cards) => cards.includes(target as HTMLElement));
      if (lane < 0) return;
      const to = laneStep(
        buttons.map((cards) => cards.map((card) => card.getBoundingClientRect())),
        { lane, card: buttons[lane]!.indexOf(target as HTMLElement) },
        event.key as GridKey,
      );
      const next = to ? buttons[to.lane]?.[to.card] : null;
      next?.focus({ preventScroll: true });
      next?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    },
  };
  useShortcutScope({ scope: inboxBoardShortcuts, handlers: { move: cardKey, ends: cardKey } });
  // A narrow page (a narrow window, or a wide sidebar): the Project chip takes a row of its own under the
  // header, as on a phone, so it is never cut to a few letters.
  const [narrowHead, setNarrowHead] = useState(false);
  const [compactHead, setCompactHead] = useState(false);
  useLayoutEffect(() => {
    const el = pageRef.current;
    if (!el || phone) return;
    const measure = () => {
      setNarrowHead(el.clientWidth > 0 && el.clientWidth < BOARD_FILTER_ROW_BELOW);
      setCompactHead(el.clientWidth > 0 && el.clientWidth < BOARD_HEAD_COMPACT_BELOW);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [phone, model !== null]);
  const marks = useCardMarks(cards, props.marks === true && model !== null, pageRef, `${view}|${listed}|${phone}|${phone && open ? 'card' : ''}`);
  const markOf = (card: InboxCardWire): InboxCardMark | null => {
    const ref = inboxCardMarkRef(card);
    if (!ref) return null;
    const mark = marks.get(card.id);
    return mark && mark.url === ref.url ? mark : { kind: ref.kind === 'issue' ? 'issue' : 'pr', ref: ref.ref, url: ref.url, state: 'unknown', title: null };
  };

  // Select mode (useBoardSelect.tsx, the Pull requests board's): pick cards across the lanes, the List or a phone's
  // Board, move them together. A phone's Board also lists Done's older cards (All done).
  const select = useBoardSelect({
    offered: (phone || view === 'lanes') && model !== null,
    scene: phone ? 'phone' : view,
    phone,
    cards: phone ? cards.filter((card) => card.column !== 'dropped') : cards.filter(onLanes),
    cardsNow: () => cardsRef.current,
    page: pageRef,
    machineNames, machines: props.machines,
    failed, setFailed,
    setSaid,
    onChanged: (changed) => props.onChanged(changed),
    onToast: props.onToast,
    layout: columns.layout,
    onPlace: columns.place,
  });
  const common: CardCommon = {
    picks: select.picks,
    visitLook: props.visitLook,
    machineLooks: props.machineLooks ?? NO_LOOKS,
    handled: props.handled,
    now,
    phone,
    openId: props.openCard,
    menuId,
    menuKeys,
    rowOf: props.rowOf,
    markOf,
    projectOfCard: (card) => {
      if (!cardsShowProject) return null;
      const name = names.get(card.project_id);
      return name ? { name, root: projectOf(card)?.root ?? '' } : null;
    },
    onOpen: (card) => props.onOpenCard(card.id),
    onOpenThread: props.onOpenThread,
  };

  // The one filter (approval "board-initiatives"): an icon at the header's right, its picks as tokens left
  // of it (on their own row on a phone or a narrow page), and the way back to every card when it hides them all.
  const showFilter = model !== null && props.onProject !== undefined;
  const filtered = project !== null || initiative !== null;
  const filterProps = {
    projects: offered,
    names,
    project,
    onProject: (next: string | null) => props.onProject?.(next),
    initiatives,
    counts: filterCounts,
    initiative,
    onInitiative: (next: string | null) => props.onInitiative?.(next),
    onManage: setManaging,
    phone,
  };
  const filter = showFilter ? <BoardFilter {...filterProps} tokens={!phone && !narrowHead} /> : null;
  const tokenRow = showFilter && (phone || narrowHead) && filtered ? <BoardFilterTokens {...filterProps} /> : null;
  // What the filter shows, in words: "Shape", "plannotator", "Shape in plannotator".
  const scope = initiativeName && projectName ? `${initiativeName} in ${projectName}` : (initiativeName ?? projectName ?? 'this project');
  const inProject = <b dir="auto">{scope}</b>;
  const showAll = (
    <button
      type="button"
      className="ib-btn ib-sm"
      onClick={() => {
        if (props.onClearFilter) props.onClearFilter();
        else {
          if (project !== null) props.onProject?.(null);
          if (initiative !== null) props.onInitiative?.(null);
        }
        requestAnimationFrame(() => document.getElementById(titleId)?.focus());
      }}
      data-board-show-all=""
    >
      {initiative !== null ? 'Show all cards' : 'Show all projects'}
    </button>
  );
  // Say a new filter once it lands (not on the first draw).
  const saidFilter = useRef(`${project}|${initiative}`);
  useEffect(() => {
    const key = `${project}|${initiative}`;
    if (saidFilter.current === key) return;
    saidFilter.current = key;
    setSaid(filtered ? `Showing the cards in ${scope}.` : 'Showing every card.');
  }, [project, initiative, scope, filtered]);

  let body: ReactNode;
  if (!model) body = props.error ? <div className="ib-error">{props.error}</div> : <div className="ib-bload" aria-busy="true" />;
  else if (phone && filtered && cards.length === 0)
    body = (
      <div className="ib-bempty ib-bempty-in" data-board-empty="project">
        <span>No cards in {inProject}</span>
        {showAll}
      </div>
    );
  else if (phone) body = <PhoneBoard cards={cards} counts={counts} {...common} onRestore={(card) => move(card, { op: 'restore' })} />;
  else if (view === 'done')
    body = (
      <CardList
        title="Done"
        empty={filtered ? <>Nothing done in {inProject} yet.</> : 'Nothing done yet. A card goes here when its work is merged, live or finished.'}
        cards={cards.filter((c) => c.column === 'done')}
        {...common}
      />
    );
  else if (view === 'cancelled')
    body = <CancelledPage cards={cards} inProject={filtered ? inProject : null} onRestore={(card) => move(card, { op: 'restore' })} onSeeDrops={props.onSeeDrops} unseen={drops} />;
  else if (listed) body = <BoardList cards={cards} {...common} onMove={(card, lane) => void moveToLane(card, lane)} />;
  else body = <Lanes cards={cards} {...common} open={open} onMove={(card, lane) => void moveToLane(card, lane)} />;

  const titleId = useId();
  const panel = open ? (
    <OpenedCard
      key={open.id}
      card={open}
      projectName={names.get(open.project_id) ?? projectOf(open)?.name ?? ''}
      projectRoot={projectOf(open)?.root ?? null}
      sessions={sessionsOf(open)}
      live={sessionsOf(open)?.projects.flatMap((g) => g.sessions) ?? null}
      machine={props.machines?.linked.find((m) => m.id === farMachine(open)) ?? null}
      onHeld={(cause) => props.onToast?.(errorToast(cause, ''))}
      phone={phone}
      now={now}
      rowOf={props.rowOf}
      onClose={() => props.onOpenCard(null)}
      onMove={async (change, fromMenu) => void (await move(open, change, fromMenu, undefined, farMachine(open) === null ? columns.layout.laneOf(open)?.id : undefined))}
      onLane={(lane) => void moveToLane(open, lane)}
      dropAsk={dropAsk?.id === open.id ? dropAsk.n : 0}
      onSend={() => openSend(open)}
      onChanged={props.onChanged}
      onOpenThread={(threadId) => props.onOpenThread(open, threadId)}
      // A linked machine's card: compose opens with To empty, its folder menu offering that machine's agents.
      onCreateThread={(session, opener) => props.onCreateThread(open, farMachine(open) ? null : session, opener)}
      initiatives={cardInitiatives(model?.initiatives ?? [], initiatives)}
      onInitiative={(next) => void setInitiative(open, next)}
      onPriority={priority.takes(open) ? (next) => priority.set(open, next) : undefined}
    />
  ) : null;

  // On a phone an opened card is a screen of its own, over the Board.
  if (phone && panel) {
    return (
      <BoardColumnsContext.Provider value={columns.layout}>
        <section className="ib-bpage ib-bpage-card" aria-label={`Card: ${open!.title}`} data-board-page="" data-board-view="card">
          {panel}
          {sendingCard && <SendDialog card={sendingCard} sessions={sessionsOf(sendingCard)} projects={props.projects} home={props.home} phone={phone} onClose={() => setSendingCard(null)} onSend={sendExisting} />}
        </section>
      </BoardColumnsContext.Provider>
    );
  }

  return (
    <BoardColumnsContext.Provider value={columns.layout}>
    <section ref={pageRef} className="ib-bpage" aria-labelledby={titleId} data-board-page="" data-board-view={phone ? 'phone' : view} data-board-layout={listed ? 'list' : undefined} data-card-open={open ? '' : undefined} data-selecting={select.on ? '' : undefined} data-picking={select.sheet ? '' : undefined}>
      <div className="ib-bhead" data-narrow={narrowHead && !phone ? '' : undefined} data-compact={compactHead && !phone ? '' : undefined}>
        <SidebarTrigger />
        {view !== 'lanes' && !phone ? (
          <>
            <button type="button" className="ib-bback" data-board-back="" onClick={() => props.onView('lanes')}>
              <Icon name="chevL" size={16} />
              Board
            </button>
            <h1 id={titleId} tabIndex={-1}>
              {view === 'done' ? 'Done' : 'Cancelled'}
            </h1>
          </>
        ) : (
          <>
            <h1 id={titleId} tabIndex={-1}>
              Board
            </h1>
          </>
        )}
        <span className="ib-bsp" />
        {!select.actions && !phone && view === 'lanes' && model && <LayoutSwitch layout={layout} onLayout={setLayout} compact={compactHead} labelledBy={titleId} />}
        {/* The one filter (approval "board-initiatives"): its tokens, then its icon, right of the gap. */}
        {filter}
        {/* While cards are picked, "N selected" · Move to take the place of the "?", the links and New card (the PR board's bar). */}
        {select.actions ?? (
          <>
            {/* The "?" sits left of Done and Cancelled (the intro mock). */}
            {(view === 'lanes' || phone) && (
              <Tip content="About the Board">
                <button type="button" className="ib-iconbtn ib-babout" aria-label="About the Board" aria-haspopup="dialog" onClick={() => setIntro(true)} data-board-about="">
                  <Icon name="question" size={17} />
                </button>
              </Tip>
            )}
            {!phone && view === 'lanes' && model && (
              <nav className="ib-blinks" aria-label="Cards out of the lanes">
                <a href="#board=done" data-board-link="done" onClick={(event) => (event.preventDefault(), props.onView('done'))}>
                  All done
                </a>
                <span aria-hidden="true">·</span>
                <a href="#board=cancelled" data-board-link="cancelled" onClick={(event) => (event.preventDefault(), props.onView('cancelled'))}>
                  Cancelled {formatCount(counts.dropped)}
                </a>
              </nav>
            )}
            {(view === 'lanes' || phone) && <NewCardButton disabled={homeProjects.length === 0 && !(live && live.length > 0)} bare={phone || compactHead} onOpen={() => openCreate('backlog')} />}
          </>
        )}
        {select.button}
        {props.tidy && (view === 'lanes' || phone) && (
          <TidyMenu tidy={props.tidy} phone={phone} className="ib-bhead-more" onRefresh={() => props.onChanged()} onEditColumns={model ? () => setEditingColumns(true) : undefined} />
        )}
      </div>
      {tokenRow && <div className="ib-bfbar">{tokenRow}</div>}
      {model && drops.length > 0 && view !== 'cancelled' && (
        <DroppedNotice drops={drops} onRestore={(card) => move(card, { op: 'restore' })} onSeen={() => props.onSeeDrops(drops.map((card) => card.id))} onOpenCancelled={phone ? null : () => props.onView('cancelled')} />
      )}
      {failed && !select.sheet && (
        <div className="ib-error ib-bfail" role="alert">
          {failed}
        </div>
      )}
      <CardMenu
        className="ib-bmain"
        cardOf={(id) => allCards.find((c) => c.id === id) ?? null}
        rowOf={props.rowOf}
        onTarget={setMenuId}
        onColumn={(card, lane) => void moveToLane(card, lane, true)}
        onRestore={(card) => void move(card, { op: 'restore' })}
        onDrop={(card) => {
          setDropAsk((ask) => ({ id: card.id, n: (ask?.n ?? 0) + 1 }));
          props.onOpenCard(card.id);
        }}
        onOpenThread={props.onOpenThread}
        initiatives={initiatives}
        onInitiative={(card, next) => void setInitiative(card, next)}
        priority={priority}
      >
        {body}
        {panel}
        {model && view === 'lanes' && !phone && liveCount === 0 && !open && filtered && (
          <div className="ib-bempty" data-board-empty="project">
            <span>Nothing in flight in {inProject}</span>
            {showAll}
          </div>
        )}
        {model && view === 'lanes' && !phone && liveCount === 0 && !open && !filtered && (
          <div className="ib-bempty" data-board-empty="">
            No cards yet
            <button type="button" className="ib-btn ib-sm" onClick={() => void promptCopy.copy()} data-board-empty-copy="">
              <Icon name={promptCopy.state === 'copied' ? 'check' : 'copy'} size={14} />
              {promptCopy.state === 'copied' ? 'Copied' : 'Copy prompt'}
            </button>
          </div>
        )}
      </CardMenu>
      <div className="ib-sr" aria-live="polite" data-board-live="">
        {said}
      </div>
      {creating && (
        <NewCardDialog
          projects={homeProjects}
          defaultProject={props.defaultProject}
          sessions={sessions}
          home={props.home}
          phone={phone}
          initialMode={creating}
          initiatives={initiatives}
          defaultInitiative={newCardInitiative(initiative)}
          onClose={() => setCreating(null)}
          onCreate={create}
        />
      )}
      {managing && (
        <InitiativesDialog
          initiatives={initiatives}
          across={across}
          start={managing}
          phone={phone}
          onClose={() => setManaging(null)}
          onChanged={() => props.onChanged()}
          onCloseWithUndo={undoableInitiatives}
          fallbackFocus={() => pageRef.current?.querySelector<HTMLElement>('[data-board-filter-button]') ?? null}
        />
      )}
      {editingColumns && (
        <EditColumnsDialog
          wire={columns.wire}
          phone={phone}
          onSaved={columns.took}
          onClose={() => setEditingColumns(false)}
          onCloseWithUndo={(undo) => props.onToast?.({ icon: 'check', lead: undo.lead, detail: undo.detail, onUndo: () => void undoColumns(undo) })}
          fallbackFocus={() => pageRef.current?.querySelector<HTMLElement>('[data-tidy-menu]') ?? null}
        />
      )}
      {intro && <BoardIntro mcpCommand={props.mcpCommand} phone={phone} onClose={() => setIntro(false)} />}
      {sendingCard && <SendDialog card={sendingCard} sessions={sessionsOf(sendingCard)} projects={props.projects} home={props.home} phone={phone} onClose={() => setSendingCard(null)} onSend={sendExisting} />}
      {select.sheet}
    </section>
    </BoardColumnsContext.Provider>
  );
}

/** Send to an agent from the opened card: New card's dialog, its text already the card's, only the agent to pick. */
function SendDialog({
  card,
  sessions,
  projects,
  home,
  phone,
  onClose,
  onSend,
}: {
  card: InboxCardWire;
  sessions: ComposeSessionsModel | null;
  projects: readonly ProjectFolder[];
  home: string | null;
  phone: boolean;
  onClose: () => void;
  onSend: (card: InboxCardWire, input: NewCardInput) => Promise<string | null>;
}) {
  return (
    <NewCardDialog
      projects={projects}
      defaultProject={card.project_id}
      sessions={sessions}
      home={home}
      phone={phone}
      initialMode="send"
      fixed={{ title: card.title, notes: card.notes }}
      onClose={onClose}
      onCreate={(input) => onSend(card, input)}
    />
  );
}

function NewCardButton({ disabled, bare, onOpen }: { disabled: boolean; bare: boolean; onOpen: () => void }) {
  const button = (
    <button type="button" className="ib-btn ib-sm ib-bnew" data-board-new="" data-bare={bare ? '' : undefined} disabled={disabled} aria-haspopup="dialog" onClick={onOpen} aria-label={bare ? 'New card' : undefined}>
      <Icon name="plus" size={15} />
      {!bare && 'New card'}
    </button>
  );
  return disabled ? <Tip content="A card needs a project: an agent's first message makes one.">{button}</Tip> : button;
}

/** "2 cancelled by an agent", with each title and reason, until the person has looked. */
function DroppedNotice({
  drops,
  onRestore,
  onSeen,
  onOpenCancelled,
}: {
  drops: readonly InboxCardWire[];
  onRestore: (card: InboxCardWire) => unknown;
  onSeen: () => void;
  onOpenCancelled: (() => void) | null;
}) {
  const headingId = useId();
  return (
    <section className="ib-bdrops" aria-labelledby={headingId} data-dropped-notice={drops.length}>
      <div className="ib-bdrops-h">
        <Icon name="warn" size={16} />
        <h2 id={headingId}>
          {formatCount(drops.length)} cancelled by {drops.length === 1 ? 'an agent' : 'agents'}
        </h2>
        <span className="ib-bsp" />
        {onOpenCancelled && (
          <button type="button" className="ib-lnk" onClick={onOpenCancelled}>
            See Cancelled
          </button>
        )}
        <button type="button" className="ib-btn ib-sm" data-dropped-seen="" onClick={onSeen}>
          Got it
        </button>
      </div>
      <ul>
        {drops.map((card) => (
          <li key={card.id} data-dropped-card={card.id}>
            <span className="ib-bdrops-t" dir="auto">
              <b>{card.title}</b>
              {' · '}
              {card.dropped?.by.kind === 'agent' ? cardOwnerName({ ...card, agent: card.dropped.by }) : 'An agent'}
              {card.dropped?.reason ? `: ${card.dropped.reason}` : ''}
            </span>
            <OnceButton className="ib-btn ib-sm" data-card-restore={card.id} onClick={() => onRestore(card)} aria-label={`Restore “${card.title}”`}>
              Restore
            </OnceButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A list of cards (Done), newest move first. */
function CardList({ title, empty, cards, ...common }: CardCommon & { title: string; empty: ReactNode; cards: readonly InboxCardWire[] }) {
  const id = useId();
  return (
    <section className="ib-blist" aria-labelledby={id}>
      <h2 id={id} className="ib-blist-h" tabIndex={-1}>
        {title} <span className="ib-lane-n">{formatCount(cards.length)}</span>
      </h2>
      {cards.length > 0 ? (
        <ul className="ib-lane-cards">
          {cards.map((card) => (
            <BoardCard key={card.id} card={card} {...common} />
          ))}
        </ul>
      ) : (
        <p className="ib-lane-empty">{empty}</p>
      )}
    </section>
  );
}

/**
 * The Cancelled page (the Dropped column; approval "inbox-board-columns-v2"):
 * each card with the date, who cancelled it, the reason and Restore. Opening
 * it is the person looking at the agents' cancels.
 */
function CancelledPage({
  cards,
  inProject,
  onRestore,
  onSeeDrops,
  unseen,
}: {
  cards: readonly InboxCardWire[];
  /** Filtered to a project: its name, for the empty lines. */
  inProject: ReactNode;
  onRestore: (card: InboxCardWire) => unknown;
  onSeeDrops: (ids: readonly string[]) => void;
  unseen: readonly InboxCardWire[];
}) {
  // Opening Dropped is looking at it: the drops this page drew are marked seen, but only while the
  // page is in front (a tab in the background, or a window without focus, waits until it is).
  const unseenKey = unseen.map((card) => card.id).join(' ');
  useEffect(() => {
    if (!unseenKey) return;
    const ids = unseenKey.split(' ');
    const look = () => {
      if (!pageInFront()) return false;
      onSeeDrops(ids);
      return true;
    };
    if (look()) return;
    const retry = () => {
      if (look()) stop();
    };
    const stop = () => {
      document.removeEventListener('visibilitychange', retry);
      window.removeEventListener('focus', retry);
    };
    document.addEventListener('visibilitychange', retry);
    window.addEventListener('focus', retry);
    return stop;
  }, [unseenKey, onSeeDrops]);
  const dropped = cards.filter((c) => c.column === 'dropped').sort((a, b) => (b.dropped?.at ?? b.moved_at).localeCompare(a.dropped?.at ?? a.moved_at));
  return (
    <div className="ib-blists">
      <DroppedList cards={dropped} onRestore={onRestore} inProject={inProject} />
    </div>
  );
}
