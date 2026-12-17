/**
 * A thread one agent writes in (the owner, 2026-12-16): its face stands beside the title (thread/TitleFace.tsx), so its
 * messages draw none of their own, and the person's draw no reply arrow; names say who wrote. With two or more agents
 * every message keeps its face, which says who wrote. Read from the thread's own messages, so it never changes while
 * the thread loads.
 *
 * Held while the thread stays open: when a second agent joins, the first one's messages stay as they are and only the
 * newcomer's draw a face, so nothing the person is reading moves; the next opening shows every face.
 */
import { useRef } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { titleFaceAuthor } from './TitleFace';

/** The one agent's session, or null: several agents, a subagent, a coordinator's or a Super thread's, or one whose reply goes to another agent. */
export function soleFaceOf(messages: readonly InboxMessageWire[]): string | null {
  let sole: string | null = null;
  for (const m of messages) {
    if (m.super_event || m.coordinator_note) return null;
    if (m.author.kind !== 'agent') continue;
    if (m.author.subagent || (sole !== null && m.author.session !== sole)) return null;
    sole = m.author.session;
  }
  const top = titleFaceAuthor(messages);
  return top?.kind === 'agent' && top.session === sole ? sole : null;
}

/** `off`: a pane whose bar draws no face (a coordinator's chat, a worker's pane). */
export function useSoleFace(thread: { thread_id: string; messages: readonly InboxMessageWire[] }, off: boolean): string | null {
  const now = off ? null : soleFaceOf(thread.messages);
  const held = useRef<{ id: string; sole: string | null; off: boolean } | null>(null);
  const h = held.current;
  if (!h || h.id !== thread.thread_id || h.off !== off || (h.sole === null && now !== null)) held.current = { id: thread.thread_id, sole: now, off };
  return held.current!.sole;
}

/** Whether a message's head draws its mark: not the one agent's, nor the person's own (their name says "You"). */
export function faceOff(message: InboxMessageWire, sole: string | null): boolean {
  if (sole === null || message.coordinator_note) return false;
  return message.author.kind === 'agent' ? message.author.session === sole : true;
}
