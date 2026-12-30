/**
 * Voice dictation in the window (approval "inbox-voice", 2026-10-31). The server half and its limits are in
 * packages/server/inbox-voice.ts; docs: "Voice dictation" in docs/agent-guides/inbox-compose.md.
 *
 * This file holds what every composer shares: the saved settings and the Inbox's read of this computer, as a store,
 * so a mic deep in a thread needs no props; and `useVoiceSession`, one composer's dictation. A host calls the hook,
 * passes the result to `InboxComposerField` and `VoiceFoot`, and keeps Send off while `busy`.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { InboxVoiceSettings, InboxVoiceStatus } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { debugNote } from './debugLog';
import { clearVoiceRecovery, refreshVoiceRecovery } from './voiceRecovery';
import { useTouchScreen } from './phone';
import { microphoneUsable, microphoneWillPrompt, openVoiceRecorder } from './voiceRecorder';
import { createVoiceSession, type VoiceDeps, type VoiceLate, type VoiceSession, type VoiceView } from './voiceSession';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

/** How soon a computer that was not ready may be asked again without a person's press. */
const RECHECK_MS = 30_000;

let settings: InboxVoiceSettings | null = null;
let savedOn: boolean | undefined;
let status: InboxVoiceStatus | null = null;
let checking = false;
let checkedAt = 0;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What the Inbox says about voice now, from any read or save. */
export function adoptVoiceSettings(next: InboxVoiceSettings | null | undefined, optimistic = false): void {
  const was = settings;
  settings = next ?? null;
  if (!optimistic && next) {
    if (next.on && !savedOn) refreshVoiceRecovery();
    if (!next.on && savedOn !== false) clearVoiceRecovery();
    savedOn = next.on;
  }
  // Another engine, or back on, or another key: what was known no longer holds.
  if (was?.on !== settings?.on || was?.engine !== settings?.engine || was?.key.source !== settings?.key.source) {
    status = null;
    checkedAt = 0;
  }
  notify();
}

export function useVoiceSettings(): InboxVoiceSettings | null {
  return useSyncExternalStore(subscribe, () => settings, () => null);
}

export function useVoiceStatus(): { status: InboxVoiceStatus | null; checking: boolean } {
  const known = useSyncExternalStore(subscribe, () => status, () => null);
  const busy = useSyncExternalStore(subscribe, () => checking, () => false);
  return { status: known, checking: busy };
}

/**
 * Ask the Inbox whether voice can work here. With Codex as the engine that starts a short-lived Codex, so a ready
 * computer is asked once (a failed transcribe corrects it), and only a person's press (`fresh`) goes past the wait.
 */
export async function checkVoiceStatus(fresh = false): Promise<void> {
  if (checking || !settings?.on) return;
  if (!fresh && (status?.state === 'ready' || Date.now() - checkedAt < RECHECK_MS)) return;
  checking = true;
  notify();
  try {
    status = await inboxApi.voiceStatus(fresh);
  } catch {
    // The Inbox did not answer: nothing known, so the mic stays usable and a press says what is wrong.
  }
  checkedAt = Date.now();
  checking = false;
  notify();
}

/** The name of the computer that does the work. */
export function voiceWhere(current: InboxVoiceSettings | null): string {
  return current?.computer ?? 'this computer';
}

/** Where a key engine's audio goes: OpenAI, the own server (`api_server`: "host:port", "127.0.0.1:8000 on this computer"), or nowhere (null) while it has no usable address. */
export function voiceService(current: InboxVoiceSettings | null): string | null {
  return current?.engine === 'server' ? (current.api_server ?? null) : 'OpenAI';
}

/** Where recordings go with an own address (`api_server`): Settings and the announcement say it in these words. */
export const voiceRoute = (server: string, unencrypted = false) => `Your recordings go to ${server}${unencrypted ? ', unencrypted' : ''}.`;

/** Said where the own server is named while it has no usable address. */
export const voiceNoServer = (current: InboxVoiceSettings | null) =>
  current?.api_address_invalid ? 'Your server’s address isn’t valid, so voice is off until it’s fixed.' : `Voice needs your server’s address on ${voiceWhere(current)}.`;


export type VoiceBlock = 'nomic' | 'notready';

/** Why the mic is dimmed, if it is. `unknown` is not a block: a press finds out. */
export function voiceBlock(state: InboxVoiceStatus['state'] | undefined, usable: boolean): VoiceBlock | null {
  if (!usable) return 'nomic';
  return state === 'missing' || state === 'signedout' || state === 'apikey' || state === 'other' || state === 'nokey' ? 'notready' : null;
}

/** Whether the mic is on this device: voice on, and with Phones only, a touch screen. The touch query, never width. */
export function useVoiceShown(): boolean {
  const current = useVoiceSettings();
  const touch = useTouchScreen();
  return current?.on === true && (!current.phones_only || touch);
}

/** The mic's state on this page; asks the Inbox once a mic is on screen, never before. */
export function useVoiceBlock(shown: boolean): VoiceBlock | null {
  const { status: known } = useVoiceStatus();
  useEffect(() => {
    if (shown) void checkVoiceStatus();
  }, [shown]);
  return shown ? voiceBlock(known?.state, microphoneUsable()) : null;
}

/** Exported for the debug log's test: what a composer's dictation runs on in the browser. */
export const browserDeps: VoiceDeps = {
  open: (signal) => openVoiceRecorder(signal),
  // The opt-in debug log; a no-op while debug is off.
  note: debugNote,
  prompts: microphoneWillPrompt,
  transcribe: (clip, signal) => inboxApi.transcribeVoice(clip, signal),
  notReady: (state) => {
    status = { state, plan: null };
    notify();
  },
  now: () => performance.now(),
  every: (ms, run) => {
    const timer = setInterval(run, ms);
    return () => clearInterval(timer);
  },
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export interface VoiceHandle {
  session: VoiceSession;
  view: VoiceView;
  /** Send waits: the reply could otherwise go out without the words. */
  busy: boolean;
}

/**
 * `ownsEscape` false: Esc stays with what covers the box (its status is out of sight, so it cannot be what Esc means).
 * `late`: a take being transcribed outlives its field, and this takes its words (voiceSession.ts `attach`). It can run
 * after this host is gone, with the last one it was given, and is told the `key` the take's session was made for.
 * `key`: another key is another session, so a take never moves to the next one's field (a thread's box, thread by
 * thread). The old one's take, or one whose host goes, is stopped rather than dropped: what was said is transcribed
 * into `late`.
 */
export function useVoiceSession(ownsEscape = true, late?: (outcome: VoiceLate, key?: string) => void, key?: string, recovery = key ? `reply:${key}` : 'field'): VoiceHandle {
  const lateRef = useRef(late);
  lateRef.current = late;
  const make = () => ({ key, session: createVoiceSession(browserDeps, late && ((outcome) => lateRef.current?.(outcome, key))) });
  const [made, remake] = useState(make);
  const current = made.key === key ? made : make();
  if (current !== made) remake(current);
  const session = current.session;
  // A layout cleanup, so it runs before the field's own detach (a passive one), which would drop a take still recording.
  useLayoutEffect(() => (key === undefined ? undefined : () => session.stop()), [session, key]);
  const view = useSyncExternalStore(session.subscribe, session.view, session.view);
  const busy = view.phase !== 'idle';
  const enabled = useVoiceSettings()?.on;
  useEffect(() => {
    if (enabled) return session.recovery?.(recovery);
    if (enabled === false && (session.view().kept || session.view().phase !== 'idle')) session.discard();
  }, [enabled, session, recovery]);
  useEffect(() => {
    if (view.phase !== 'listening') return;
    const flush = () => { if (document.hidden) session.checkpoint?.(); };
    document.addEventListener('visibilitychange', flush);
    return () => document.removeEventListener('visibilitychange', flush);
  }, [session, view.phase]);
  // Esc belongs to the voice control only while it is running, and this press only cancels: it does not also close
  // the box or the dialog. A plain capture listener, so no shortcut registry entry, as approved.
  useEffect(() => {
    if (!busy || !ownsEscape) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeCompositionKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      session.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [busy, ownsEscape, session]);
  return useMemo(() => ({ session, view, busy }), [session, view, busy]);
}
