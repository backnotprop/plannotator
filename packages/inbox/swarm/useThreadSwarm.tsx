import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-attachments';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import { FILE_MIN_WIDTH, THREAD_BESIDE_FILE_WIDTH, mainWidthOf, paneGutters } from '../stack';
import { useSwarmSwitch } from './swarmOn';
import { shareThreadSwarm } from './swarmThreadShare';
import { GhostButton } from './GhostButton';
import { GhostPane, type GhostFilesHost } from './GhostPane';
import { SwarmSummary, type SwarmStarts } from './SwarmSummary';
import type { SwarmRemoveHost } from './swarmRemove';
import type { ReplyBoxRecipients } from '../components/reply/replyBoxSeams';
import type { MachineView, TaggableModel } from '../api';
import { RECIPIENTS_MAX, toggleRecipient, type RecipientPerson } from '../replyRecipients';
import { SwarmSelectAll } from './SwarmSelectAll';
import { swarmReplyPicks } from './swarmReplyPicks';
import type { ThreadNames } from '../thread/useThreadSessions';
import { MakeSwarmFoot } from './MakeSwarm';

export { useSwarmAddLink } from './MakeSwarm';
/** A super thread's top line takes this slot when the thread has no swarm (super/SuperTopLine.tsx); Thread.tsx imports it from here. */
export { useSuperLine } from '../super/SuperTopLine';

/**
 * Whether the ghost pane covers its thread instead of opening beside it: on the rule an open file follows (stack.ts),
 * the thread's 440 px column and a 480 px pane must both fit the room the list and its panes share (the list itself
 * steps aside while the pane is open, swarm.css). Measured before paint and on every resize while it is open.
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
 * A swarm thread's pieces in its pane (docs/agent-guides/inbox-swarm.md; approval "inbox-swarm-thread-ui"), only while
 * Swarm is on (swarmOn.ts) and the thread is a swarm (its read's `swarm`): the Ghost button for the top bar, the
 * summary row for the line under the title, and the ghost pane beside the thread. Off, or not a swarm: all null, and
 * the thread is drawn as before. ThreadPane only places them.
 */
export function useThreadSwarm(input: {
  thread: { thread_id: string; swarm?: InboxThreadSwarm; project?: SwarmStarts['project'] };
  /** The thread's name for each of its agents, and every name one has or had there. */
  names?: ThreadNames;
  had?: ReadonlySet<string>;
  /** The thread's linked computer; null: this one. */
  machine?: MachineView | null;
  /** The thread's title, as its bar shows it. */
  title: string;
  phone: boolean;
  /** A file is open beside the thread: the ghost pane gives way to it, and opening the ghost pane closes it. */
  fileOpen: boolean;
  closeFile: () => void;
  /** How a file sent in the ghost thread opens: as the thread's own do. */
  files?: GhostFilesHost;
  /** The thread's toast (Remove's, with Undo). */
  onToast?: SwarmRemoveHost['onToast'];
  /** Read the thread again (after Add an agent or Remove). */
  changed?: SwarmRemoveHost['changed'];
}): { open: boolean; beside: boolean; button: ReactNode; row: ReactNode; pane: ReactNode; make: ReactNode; close: () => void } {
  const switchOn = useSwarmSwitch();
  const swarm = switchOn ? (input.thread.swarm ?? null) : null;
  const threadId = input.thread.thread_id;
  const [open, setOpen] = useState(false);
  /** The file open now was opened from the ghost pane: closing it goes back there. */
  const fromGhost = useRef(false);
  useEffect(() => {
    fromGhost.current = false;
    setOpen(false);
  }, [threadId]);
  useEffect(() => {
    if (input.fileOpen) return setOpen(false);
    if (fromGhost.current) setOpen(true);
    fromGhost.current = false;
  }, [input.fileOpen]);
  const files = input.files && { ...input.files, open: (file: InboxAttachmentState) => ((fromGhost.current = true), input.files!.open(file)) };
  const shown = !!swarm && open;
  const covers = useGhostCovers(shown && !input.phone);
  const close = useCallback(() => setOpen(false), []);
  const show = () => {
    if (input.fileOpen) input.closeFile();
    setOpen(true);
  };
  // The plan card inside a message reads this read (swarmThreadShare.ts), and its Ghost thread opens the pane.
  const showRef = useRef(show);
  showRef.current = show;
  const openGhost = useCallback(() => showRef.current(), []);
  useLayoutEffect(() => {
    shareThreadSwarm(threadId, swarm ? { swarm, names: input.names, openGhost, phone: input.phone } : null);
  }, [threadId, swarm, input.names, openGhost, input.phone]);
  useLayoutEffect(() => () => shareThreadSwarm(threadId, null), [threadId]);
  // Not a swarm: with Swarm on, the "N sessions" list's foot offers Make this a swarm (MakeSwarm.tsx).
  const make = switchOn && !input.thread.swarm ? <MakeSwarmFoot threadId={threadId} changed={input.changed} /> : null;
  if (!swarm) return { open: false, beside: false, button: null, row: null, pane: null, make, close };
  return {
    close,
    make: null,
    open: shown,
    beside: shown && !input.phone && !covers,
    button: <GhostButton unread={swarm.ghost_unread ?? 0} open={shown} onToggle={() => (shown ? close() : show())} />,
    row: <SwarmSummary threadId={threadId} names={input.names} had={input.had} swarm={swarm} phone={input.phone} host={{ onToast: input.onToast, changed: input.changed }} starts={input.thread.project && (!input.machine || (input.machine.marks ?? []).includes('swarm-starts')) ? { project: input.thread.project, machine: input.machine ?? null } : undefined} onGhost={show} />,
    pane: shown ? <GhostPane key={threadId} threadId={threadId} title={input.title} swarm={swarm} phone={input.phone} full={input.phone || covers} files={files} onClose={close} /> : null,
  };
}

/**
 * The reply's recipients in a swarm thread while Swarm is on: the same control, its rows ticked in and out
 * (swarmReplyPicks.ts) under "Select all" (SwarmSelectAll.tsx), through ui's `many`; `lead` is the agent the reply goes
 * to by itself (Thread's followed session). Otherwise, or with one recipient at most, `box` as is.
 */
export function useSwarmReply(thread: { swarm?: InboxThreadSwarm }, lead: string | null, box: ReplyBoxRecipients | undefined): ReplyBoxRecipients | undefined {
  const on = useSwarmSwitch();
  if (!box || !on || !thread.swarm) return box;
  const max = box.maxRecipients ?? RECIPIENTS_MAX;
  if (max <= 1) return box;
  const { rows, toggle, onChange } = box;
  const chosen = box.chosen.map((one) => one.session);
  const alone = (id: string) => rows.find((row) => row.session === id)?.alone !== false;
  const picks = swarmReplyPicks({ rows, chosen, max, alone, toggle: (row) => (toggle ? toggle(row) : toggleRecipient(chosen, row.session, max, alone)), lead, onChange });
  return { ...box, many: { ...picks, head: (phone) => <SwarmSelectAll many={picks} phone={phone} /> } };
}

/** The swarm's members a reply can go to besides the thread's own agents (`useSwarmParticipants`). */
export interface SwarmAlso {
  /** Swarm is on and the swarm has a member the thread's messages do not name: read who can be tagged with the box closed too. */
  team: boolean;
  /** Those members the Inbox can deliver a reply to and wake: a live, taggable session of the `@` list (`taggable`). */
  of: (taggable: TaggableModel | null) => RecipientPerson[];
}

/**
 * The thread's agents (`participants`, from its messages) and, in a swarm thread while Swarm is on, the members a reply
 * can also go to (`swarmAlso`). A swarm one agent grew (`swarm join --for`) has members no message names: without them
 * the reply box would offer no list. A member counts once the Inbox can reach it as it reaches a tag: its session is
 * live and taggable in the `@` list. One with no session of its own there (an agent's in-process sub-agent that never
 * connected, one that ended, one on an older Plannotator, one that only reads the Inbox) is left out.
 */
export function useSwarmParticipants<P extends RecipientPerson>(thread: { swarm?: InboxThreadSwarm }, participants: P[]): { participants: P[]; swarmAlso: SwarmAlso } {
  const on = useSwarmSwitch();
  const members = on ? (thread.swarm?.members ?? null) : null;
  const swarmAlso = useMemo((): SwarmAlso => {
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
  return { participants, swarmAlso };
}
