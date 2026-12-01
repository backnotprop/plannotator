import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxThreadSquad } from '@plannotator/core/inbox-squad-types';
import { FILE_MIN_WIDTH, THREAD_BESIDE_FILE_WIDTH, mainWidthOf, paneGutters } from '../stack';
import { useSquadSwitch } from './squadOn';
import { shareThreadSquad } from './squadThreadShare';
import { GhostButton } from './GhostButton';
import { GhostPane } from './GhostPane';
import { SquadSummary } from './SquadSummary';
import type { SquadRemoveHost } from './squadRemove';
import type { ReplyBoxRecipients } from '../components/reply/replyBoxSeams';
import type { TaggableModel } from '../api';
import { RECIPIENTS_MAX, toggleRecipient, type RecipientPerson } from '../replyRecipients';
import { SquadSelectAll } from './SquadSelectAll';
import { squadReplyPicks } from './squadReplyPicks';

/**
 * Whether the ghost pane covers its thread instead of opening beside it: on the rule an open file follows (stack.ts),
 * the thread's 440 px column and a 480 px pane must both fit the room the list and its panes share (the list itself
 * steps aside while the pane is open, squad.css). Measured before paint and on every resize while it is open.
 */
function useGhostCovers(active: boolean): boolean {
  const [covers, setCovers] = useState(false);
  useLayoutEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const root = document.querySelector<HTMLElement>('.pn-inbox');
    if (!root) return;
    const measure = () => setCovers(mainWidthOf(root) - paneGutters(root) < THREAD_BESIDE_FILE_WIDTH + FILE_MIN_WIDTH);
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(root);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [active]);
  return active && covers;
}

/**
 * A squad thread's pieces in its pane (docs/agent-guides/inbox-squad.md; approval "inbox-squad-thread-ui"), only while
 * Squad is on (squadOn.ts) and the thread is a squad (its read's `squad`): the Ghost button for the top bar, the
 * summary row for the line under the title, and the ghost pane beside the thread. Off, or not a squad: all null, and
 * the thread is drawn as before. ThreadPane only places them.
 */
export function useThreadSquad(input: {
  thread: { thread_id: string; squad?: InboxThreadSquad };
  /** The thread's title, as its bar shows it. */
  title: string;
  phone: boolean;
  /** A file is open beside the thread: the ghost pane gives way to it, and opening the ghost pane closes it. */
  fileOpen: boolean;
  closeFile: () => void;
  /** The thread's toast (Remove's, with Undo). */
  onToast?: SquadRemoveHost['onToast'];
  /** Read the thread again (after Add an agent or Remove). */
  changed?: SquadRemoveHost['changed'];
}): { open: boolean; beside: boolean; button: ReactNode; row: ReactNode; pane: ReactNode } {
  const switchOn = useSquadSwitch();
  const squad = switchOn ? (input.thread.squad ?? null) : null;
  const threadId = input.thread.thread_id;
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [threadId]);
  useEffect(() => {
    if (input.fileOpen) setOpen(false);
  }, [input.fileOpen]);
  const shown = !!squad && open;
  const covers = useGhostCovers(shown && !input.phone);
  const close = useCallback(() => setOpen(false), []);
  const show = () => {
    if (input.fileOpen) input.closeFile();
    setOpen(true);
  };
  // The plan card inside a message reads this read (squadThreadShare.ts), and its Ghost thread opens the pane.
  const showRef = useRef(show);
  showRef.current = show;
  const openGhost = useCallback(() => showRef.current(), []);
  useLayoutEffect(() => {
    shareThreadSquad(threadId, squad ? { squad, openGhost, phone: input.phone } : null);
  }, [threadId, squad, openGhost, input.phone]);
  useLayoutEffect(() => () => shareThreadSquad(threadId, null), [threadId]);
  if (!squad) return { open: false, beside: false, button: null, row: null, pane: null };
  return {
    open: shown,
    beside: shown && !input.phone && !covers,
    button: <GhostButton unread={squad.ghost_unread ?? 0} open={shown} onToggle={() => (shown ? close() : show())} />,
    row: <SquadSummary threadId={threadId} squad={squad} phone={input.phone} host={{ onToast: input.onToast, changed: input.changed }} onGhost={show} />,
    pane: shown ? <GhostPane threadId={threadId} title={input.title} squad={squad} phone={input.phone} full={input.phone || covers} onClose={close} /> : null,
  };
}

/**
 * The reply's recipients in a squad thread while Squad is on: the same control, its rows ticked in and out
 * (squadReplyPicks.ts) under "Select all" (SquadSelectAll.tsx), through ui's `many`; `lead` is the agent the reply goes
 * to by itself (Thread's followed session). Otherwise, or with one recipient at most, `box` as is.
 */
export function useSquadReply(thread: { squad?: InboxThreadSquad }, lead: string | null, box: ReplyBoxRecipients | undefined): ReplyBoxRecipients | undefined {
  const on = useSquadSwitch();
  if (!box || !on || !thread.squad) return box;
  const max = box.maxRecipients ?? RECIPIENTS_MAX;
  if (max <= 1) return box;
  const { rows, toggle, onChange } = box;
  const chosen = box.chosen.map((one) => one.session);
  const alone = (id: string) => rows.find((row) => row.session === id)?.alone !== false;
  const picks = squadReplyPicks({ rows, chosen, max, alone, toggle: (row) => (toggle ? toggle(row) : toggleRecipient(chosen, row.session, max, alone)), lead, onChange });
  return { ...box, many: { ...picks, head: (phone) => <SquadSelectAll many={picks} phone={phone} /> } };
}

/** The squad's members a reply can go to besides the thread's own agents (`useSquadParticipants`). */
export interface SquadAlso {
  /** Squad is on and the squad has a member the thread's messages do not name: read who can be tagged with the box closed too. */
  team: boolean;
  /** Those members the Inbox can deliver a reply to and wake: a live, taggable session of the `@` list (`taggable`). */
  of: (taggable: TaggableModel | null) => RecipientPerson[];
}

/**
 * The thread's agents (`participants`, from its messages) and, in a squad thread while Squad is on, the members a reply
 * can also go to (`squadAlso`). A squad one agent grew (`squad join --for`) has members no message names: without them
 * the reply box would offer no list. A member counts once the Inbox can reach it as it reaches a tag: its session is
 * live and taggable in the `@` list. One with no session of its own there (an agent's in-process sub-agent that never
 * connected, one that ended, one on an older Plannotator, one that only reads the Inbox) is left out.
 */
export function useSquadParticipants<P extends RecipientPerson>(thread: { squad?: InboxThreadSquad }, participants: P[]): { participants: P[]; squadAlso: SquadAlso } {
  const on = useSquadSwitch();
  const members = on ? (thread.squad?.members ?? null) : null;
  const squadAlso = useMemo((): SquadAlso => {
    const others = (members ?? []).filter((m) => !participants.some((p) => p.session === m.session));
    return {
      team: others.length > 0,
      of: (taggable) =>
        others.flatMap((m) => {
          const found = taggable?.sessions.find((s) => s.session === m.session && s.kind === 'live' && s.taggable);
          return found ? [{ host: found.host ?? m.host, session: m.session, name: found.name }] : [];
        }),
    };
  }, [members, participants]);
  return { participants, squadAlso };
}
