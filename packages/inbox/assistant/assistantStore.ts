/**
 * The Inbox assistant in the window (server inbox-assistant-routes.ts), behind the experimental switch `assistant`.
 * App adopts the switch from each settings read (app/experimentalSwitches.ts); off, nothing here reads, draws or
 * listens. On, Settings shows its section, and New message offers "Inbox assistant" in To once it is turned on there.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiGet, apiPost, inboxApi, type SettingsModel } from '../api';

export interface AssistantState {
  on: boolean;
  agent: string | null;
  model?: string;
  effort?: string;
  looked_at: string | null;
  looking: boolean;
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
 * New message's Send with "Inbox assistant" in To: the person's words, as they wrote them, go to the assistant, which
 * places them in the background (the thread shows where it went). The dialog closes; the draft it came from is done.
 */
export async function assistantSend(body: string, draftId: string | null, close: () => void, fail: (words: string) => void): Promise<void> {
  if (!body.trim()) return fail('Write a message first.');
  try {
    await apiPost<{ ticket: string }>('/api/inbox/assistant/send', { body });
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : 'The message was not sent. Send again to retry.');
  }
  if (draftId) void inboxApi.deleteDraft(draftId).catch(() => {});
  pickAssistant(false);
  close();
}

/** New message: whether To names the assistant; the pick ends with the dialog. */
export function useAssistantTo(): boolean {
  const on = useAssistantPicked();
  useEffect(() => () => pickAssistant(false), []);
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
