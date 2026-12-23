/**
 * Reading a session's label (the name a session was given: `/rename`, a transcript's title, a name the person gave
 * it) out of a host's `SessionLabels`, and cutting one for words CSS cannot cut. The Inbox keeps its labels store in
 * its own `sessionLabels.ts`, which re-exports these.
 */
import { graphemesOf } from '@plannotator/core/inbox-format';
import type { SessionLabels } from '../types';

/** One session's label, or null (no session, or none). Own keys only: "constructor" or "toString" is no label. */
export function labelOf(labels: SessionLabels, session: string | null | undefined): string | null {
  if (!session || !Object.hasOwn(labels, session)) return null;
  const label = labels[session];
  return typeof label === 'string' ? label : null;
}

/**
 * A label cut to `max` characters (user-perceived ones, `graphemesOf`, so a family emoji or a flag is never split)
 * for words that cannot be cut by CSS (a tooltip, a spoken name): the start and the end kept with "…" between, so
 * "Fix login redirect for SSO users" stays told apart from "Fix login redirect for the admin".
 */
export function shortLabel(label: string, max = 32): string {
  const chars = graphemesOf(label);
  if (chars.length <= max) return label;
  const head = Math.ceil((max - 1) / 2);
  const tail = max - 1 - head;
  return `${chars.slice(0, head).join('').trimEnd()}…${chars.slice(chars.length - tail).join('').trimStart()}`;
}
