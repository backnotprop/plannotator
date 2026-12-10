/**
 * The Inbox assistant in the window (server inbox-assistant-routes.ts), behind the experimental switch `assistant`.
 * App adopts the switch from each settings read (app/experimentalSwitches.ts); off, nothing here reads, draws or
 * listens. On, Settings shows its section, and New message offers "Inbox assistant" in To once it is turned on there.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { INBOX_ASSISTANT_WAITING_HOST, type InboxDraftTo } from '@plannotator/core/inbox-types';
import { apiGet, apiPost, type SettingsModel } from '../api';

export interface AssistantState {
  on: boolean;
  agent: string | null;
  model?: string;
  effort?: string;
  looked_at: string | null;
  looking: boolean;
  /** Why the last look around did not run, else null. */
  look_error?: string | null;
}

let switchOn = false;
let state: AssistantState | null = null;
let picked = false;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** App: the settings read's switch (`experimental.assistant`, present only while on). */
export function useAssistantSwitchFromSettings(settings: Pick<SettingsModel, 'experimental'> | null): void {
  const next = (settings?.experimental as { assistant?: { on?: boolean } } | null | undefined)?.assistant?.on === true;
  useEffect(() => {
    if (next === switchOn) return;
    switchOn = next;
    if (!next) state = null;
    tell();
    if (next) void readAssistant();
  }, [next]);
}

export async function readAssistant(): Promise<void> {
  if (!switchOn) return;
  try {
    state = (await apiGet<{ assistant: AssistantState }>('/api/inbox/assistant')).assistant;
  } catch {
    state = null;
  }
  tell();
}

export async function saveAssistant(change: Partial<Pick<AssistantState, 'on' | 'agent'>> & { model?: string | null; effort?: string | null }): Promise<void> {
  state = (await apiPost<{ assistant: AssistantState }>('/api/inbox/assistant', change)).assistant;
  tell();
}

/**
 * New message's Send with "Inbox assistant" in To, at the end of New message's own Send (its checks, its files, its
 * busy state and key): the words and files, as any Send carries them, go to the assistant, which places them in the
 * background (the thread shows where it went). The same key again answers the same message; the server drops the
 * draft once it holds the message. Throws as a Send does.
 */
export async function assistantSend(input: { body: string; uploads: string[]; idempotency_key: string; draft_id?: string; project_id?: string }): Promise<void> {
  await apiPost<{ ticket: string }>('/api/inbox/assistant/send', input);
  pickAssistant(false);
}

/** A draft saved with "Inbox assistant" in To keeps it so (`to.host`), and opens with it picked again. */
export const ASSISTANT_DRAFT_TO: InboxDraftTo = { host: INBOX_ASSISTANT_WAITING_HOST, session: 'assistant', project_root: null, project_name: null, started_at: null };

/** New message: whether To names the assistant (a draft saved to it opens with it); the pick ends with the dialog. */
export function useAssistantTo(draftTo?: { host: string } | null): boolean {
  const on = useAssistantPicked();
  const fromDraft = draftTo?.host === INBOX_ASSISTANT_WAITING_HOST;
  useEffect(() => {
    if (fromDraft) pickAssistant(true);
    return () => pickAssistant(false);
  }, [fromDraft]);
  return on;
}

/** Whether the switch is on (Settings' section shows). */
export const useAssistantSwitch = (): boolean => useSyncExternalStore(subscribe, () => switchOn, () => false);
/** The assistant's settings while the switch is on, else null. */
export const useAssistantState = (): AssistantState | null => useSyncExternalStore(subscribe, () => (switchOn ? state : null), () => null);
/** Whether New message may offer it: the switch on, and the assistant turned on with an agent. */
export const useAssistantReady = (): boolean => useSyncExternalStore(subscribe, () => switchOn && !!state?.on && !!state.agent, () => false);

/** New message's To picked "Inbox assistant" (one dialog at a time; any other pick or a close clears it). */
export const useAssistantPicked = (): boolean => useSyncExternalStore(subscribe, () => picked && switchOn, () => false);
export function pickAssistant(next: boolean): void {
  if (picked === next) return;
  picked = next;
  tell();
}
