/**
 * Claude Code's "You should know" notes, from a session's connection into the session's thread (issue #6574; guide:
 * docs/agent-guides/inbox-messages.md, "Side notes"). The connection tells each note as a `side_note` event; the note
 * is kept on the thread's root (`store.addSideNote`), on the computer the thread is on.
 *
 * Which thread, on evidence only: the one the session wrote in last since its current or just-ended turn began (a note
 * takes seconds to write, so its turn may be over), else the one whose message began that turn, else the session's only
 * open thread. None, or an archived one: the note stays in the terminal.
 */
import { type InboxSideNoteTold, inboxSideNoteTold } from "@plannotator/core/inbox-folding";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { FAR_DELIVERED_ROUTE } from "./inbox-far-tags";
import type { InboxFarWakes } from "./inbox-far-wakes";
import { SHARED_DAYS } from "./inbox-shared-session";

export interface SideNotePlace {
  thread: string;
  /** The linked computer the thread is on; null: this one. */
  machine: string | null;
}

export interface SideNoteEvidence {
  /** The session's current or just-ended turn: when it began, and the thread of the message that began it. Null: not known. */
  turn: { since: number; thread: SideNotePlace | null } | null;
  /** Where the session itself wrote last. */
  wrote: (SideNotePlace & { at: number }) | null;
  /** Its open threads. */
  open: readonly SideNotePlace[];
}

export function sideNotePlace({ turn, wrote, open }: SideNoteEvidence): SideNotePlace | null {
  if (turn && wrote && wrote.at >= turn.since) return wrote;
  return turn?.thread ?? (open.length === 1 ? open[0]! : null);
}

export interface SideNotesDeps {
  store: InboxStore;
  /** A session's turn as its connection last said (inbox-sessions.ts); null: not heard from since this Inbox started. */
  turnOf: (session: string) => { turnAt: number | null; turnItem?: string } | null;
  /** The session and the ones its conversation continues. */
  sameAs: (session: string) => readonly string[];
  /** Its open threads here (inbox-shared-session.ts). */
  open: (sessions: readonly string[]) => readonly string[];
  farWakes: Pick<InboxFarWakes, "find" | "wokeFrom">;
  machines: () => {
    holdWrite: (machine: string, route: string, body: Record<string, unknown>, thread: string | null, waitMs: number) => unknown;
    heldWrite: (key: string) => { thread?: string | null } | null;
    listedRows: (machine: string) => readonly InboxListRow[] | null;
    machinesView: () => readonly { id: string }[];
  } | null | undefined;
}

export function createInboxSideNotes({ store, turnOf, sameAs, open, farWakes, machines }: SideNotesDeps) {
  /** Where each session last wrote on a linked computer: that message is only there. */
  const wroteFar = new Map<string, { thread: string; machine: string; at: number }>();
  const here = (thread: string): SideNotePlace => ({ thread, machine: null });

  const threadOf = (id: string): SideNotePlace | null => {
    const message = store.message(id.replace(/-stop$/, ""));
    if (message) return here(message.thread_id);
    const far = farWakes.find(id)[0];
    return far ? { thread: far.thread_id, machine: far.machine } : null;
  };
  const archived = ({ thread, machine }: SideNotePlace): boolean =>
    machine ? (machines()?.listedRows(machine)?.find((row) => row.thread_id === thread)?.resolved_at ?? null) !== null : store.message(thread)?.resolved_at !== null;

  /** Whether a linked computer's thread is open as one here is (inbox-shared-session.ts). With no list of that computer yet, it is. */
  const openThere = ({ thread, machine }: { thread: string; machine: string }): boolean => {
    const rows = machines()?.listedRows(machine);
    if (!rows) return !!machines()?.machinesView().some((one) => one.id === machine);
    const row = rows.find((one) => one.thread_id === thread);
    return !!row && row.resolved_at === null && Date.parse(row.last_at) >= Date.now() - SHARED_DAYS * 86_400_000;
  };

  const evidence = (session: string, state: { turnAt: number | null; turnItem?: string }): SideNoteEvidence => {
    const sessions = sameAs(session);
    // A subagent signs with its session, and its thread may be another (inbox-subagent-place.ts).
    const wrote = sessions.flatMap((one) => {
      const last = store.lastWroteOf(one);
      const far = wroteFar.get(one);
      return [...(last?.author.kind === "agent" && !last.author.subagent ? [{ ...here(last.thread_id), at: Date.parse(last.created_at) }] : []), ...(far ? [far] : [])];
    });
    const there = sessions.flatMap((one) => [...farWakes.wokeFrom(one).map((wake) => ({ thread: wake.thread_id, machine: wake.machine })), ...(wroteFar.has(one) ? [wroteFar.get(one)!] : [])]);
    return {
      turn: state.turnAt === null ? null : { since: state.turnAt, thread: state.turnItem ? threadOf(state.turnItem) : null },
      wrote: wrote.sort((a, b) => b.at - a.at)[0] ?? null,
      open: [...open(sessions).map(here), ...[...new Map(there.map((place) => [place.thread, place])).values()].filter(openThere)],
    };
  };

  /** The thread that has the note already: its answer was lost, or the plugin was loaded again. */
  const toldIn = (session: string, note: InboxSideNoteTold, key: string): string | null => {
    const sessions = new Set(sameAs(session));
    for (const thread of store.sessionThreads((one) => sessions.has(one))) if (store.message(thread)?.side_notes?.some((one) => one.id === note.id)) return thread;
    return machines()?.heldWrite(key)?.thread ?? null;
  };

  return {
    /** `session` itself wrote in a linked computer's thread: send_message's answer from there (inbox-mcp-far-reply.ts). */
    wroteThere(session: unknown, said: unknown): void {
      const { thread_id, machine } = (said ?? {}) as { thread_id?: unknown; machine?: { id?: unknown } };
      if (typeof session === "string" && typeof thread_id === "string" && typeof machine?.id === "string") wroteFar.set(session.trim(), { thread: thread_id, machine: machine.id, at: Date.now() });
    },
    /** A note a session's connection told: the thread it is in now, or null (it stays in the terminal). Undefined: not known yet, so it is told again. */
    take(author: { host: string; session: string }, raw: unknown): string | null | undefined {
      const note = inboxSideNoteTold(raw);
      if (!note) return null;
      const key = `side-note:${note.id}`;
      const told = toldIn(author.session, note, key);
      if (told) return told;
      const state = turnOf(author.session);
      if (!state) return undefined;
      const place = sideNotePlace(evidence(author.session, state));
      if (!place || archived(place)) return null;
      if (!place.machine) store.addSideNote(place.thread, { ...note, ...author });
      // An older Inbox there refuses it (it names no reply), so the note stays in the terminal until that one updates.
      else if (!machines()?.holdWrite(place.machine, FAR_DELIVERED_ROUTE, { idempotency_key: key, message_id: place.thread, ...author, side_note: note }, place.thread, 0)) return null;
      return place.thread;
    },
  };
}
