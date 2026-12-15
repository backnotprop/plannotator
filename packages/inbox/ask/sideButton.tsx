import { createContext, useContext, type ReactNode } from 'react';
import { INBOX_HOST_NAMES, type InboxAskReason } from '@plannotator/core/inbox-types';
import { HostMark, hostHasMark } from '../icons';

/** How the selection bar draws Side (ui AnnotationToolbar `sideButton`): icon-only, named by its tooltip. */
export interface SideButton {
  /** The glyph; absent: ui's two speech bubbles. */
  icon?: ReactNode;
  /** The tooltip and the accessible name. */
  label: string;
  /** Why the thread's owner can't be asked now: Side is drawn in its place, disabled, with this as its tooltip and name. */
  off?: string;
  /** With `off`: Debug in Side's hover card (sideDebug.ts), when this computer can start that agent in the thread's folder. */
  offAction?: { label: string; onPress: () => void };
  /** With `off`: called when the selection bar shows the dimmed Side (Debug's one read of what can start here). */
  offShown?: () => void;
  /** The thread whose side chat this is (the window's open thread), for the reply box's `/side` (sideCommand.tsx). */
  thread?: string | null;
}

/** Side with no agent mark to draw: the two bubbles, "Side chat". */
const PLAIN: SideButton = { label: 'Side chat' };

/** The agent as the tooltip names it: Claude by its own name on every Claude host, the others by their host's name. */
function agentName(host: string): string | null {
  if (host === 'claude-code' || host === 'claude' || host === 'claude-app') return 'Claude';
  return INBOX_HOST_NAMES[host] ?? null;
}

/**
 * Side in the selection bar (approval "inbox-side-button", 2026-11-09): the mark of the agent that owns the
 * thread, the one `HostMark` draws beside its messages, with the tooltip "Side chat with <agent>". A host with
 * no mark of its own, or an owner nobody knows, keeps the two bubbles and "Side chat": never the neutral code
 * glyph, never a blank. A mark whose host has no name here keeps its mark and says "Side chat".
 * Never its state (working, waiting): the button asks it, whatever it does now (the person, 2026-12-15).
 */
export function sideButtonFor(host: string | null | undefined, session?: string): SideButton {
  if (!host || !hostHasMark(host)) return PLAIN;
  const name = agentName(host);
  return { icon: <HostMark host={host} agent={session} noStatus />, label: name ? `Side chat with ${name}` : PLAIN.label };
}

/** Why Side is off, as its tooltip says it (`ask_reason` on the thread's Ask read); null: no reason to show. */
export function sideOffWords(reason: InboxAskReason | undefined, host: string | null | undefined): string | null {
  if (reason === 'not_connected') return `${(host && agentName(host)) || 'This agent'} isn't connected to this Inbox`;
  if (reason === 'session_ended') return 'This session has ended';
  if (reason === 'agent_cannot_answer') return "This agent can't be asked from here";
  return null;
}

/**
 * The open thread's Side button, for the selection bars of its messages and of its open file. Absent (no
 * provider): ui's own Side, the two bubbles and the word.
 */
export const SideButtonContext = createContext<SideButton | undefined>(undefined);

export const useSideButton = (): SideButton | undefined => useContext(SideButtonContext);
