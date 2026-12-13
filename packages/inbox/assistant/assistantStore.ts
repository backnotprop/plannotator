/**
 * The Inbox assistant in the window (server inbox-assistant-routes.ts), behind the experimental switch `assistant`.
 * App adopts the switch from each settings read (app/experimentalSwitches.ts); off, nothing here reads, draws or
 * listens. On, Settings shows its section, and New message offers "Inbox assistant" in To once it has an agent to run as.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { INBOX_ASSISTANT_WAITING_HOST, type InboxDraftTo } from '@plannotator/core/inbox-types';
import { apiGet, apiPost, type SettingsModel } from '../api';
import { inboxUrl } from '../inboxUrl';

export interface AssistantState {
  agent: string | null;
  model?: string;
  effort?: string;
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

/** App: the settings read's Experimental switch (`experimental.assistant`, `{ on, env }`; absent from an older Inbox). */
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
    state = (await apiGet<{ assistant: AssistantState }>(inboxUrl('/assistant'))).assistant;
  } catch {
    state = null;
  }
  tell();
}

export async function saveAssistant(change: Partial<Pick<AssistantState, 'agent'>> & { model?: string | null; effort?: string | null }): Promise<void> {
  state = (await apiPost<{ assistant: AssistantState }>(inboxUrl('/assistant'), change)).assistant;
  tell();
}

/**
 * New message's Send with "Inbox assistant" in To, at the end of New message's own Send (its checks, its files, its
 * busy state and key): the words and files, as any Send carries them, go to the assistant, which places them in the
 * background (the thread shows where it went). The same key again answers the same message; the server drops the
 * draft once it holds the message. Throws as a Send does.
 */
export async function assistantSend(input: { body: string; uploads: string[]; idempotency_key: string; draft_id?: string; project_id?: string }): Promise<void> {
  await apiPost<{ ticket: string }>(inboxUrl('/assistant/send'), input);
  pickAssistant(false);
}

/** A draft saved with "Inbox assistant" in To keeps it so (`to.host`), and opens with it picked again. */
export const ASSISTANT_DRAFT_TO: InboxDraftTo = { host: INBOX_ASSISTANT_WAITING_HOST, session: 'assistant', project_root: null, project_name: null, started_at: null };

/** New message: whether To names the assistant (a draft saved to it opens with it, and a plain New message preselects it while ready); the pick ends with the dialog. */
export function useAssistantTo(draftTo?: { host: string } | null, preselect = false): boolean {
  const on = useAssistantPicked();
  const ready = useAssistantReady();
  const fromDraft = draftTo?.host === INBOX_ASSISTANT_WAITING_HOST;
  useEffect(() => {
    if (fromDraft || (preselect && ready)) pickAssistant(true);
  }, [fromDraft, preselect, ready]);
  useEffect(() => () => pickAssistant(false), []);
  return on;
}

/** Whether the switch is on (Settings' section shows). */
export const useAssistantSwitch = (): boolean => useSyncExternalStore(subscribe, () => switchOn, () => false);
/** The assistant's settings while the switch is on, else null. */
export const useAssistantState = (): AssistantState | null => useSyncExternalStore(subscribe, () => (switchOn ? state : null), () => null);
/** Whether New message may offer it: the switch on, and an agent to run as. */
export const useAssistantReady = (): boolean => useSyncExternalStore(subscribe, () => switchOn && !!state?.agent, () => false);

/** New message's To picked "Inbox assistant" (one dialog at a time; any other pick or a close clears it). */
export const useAssistantPicked = (): boolean => useSyncExternalStore(subscribe, () => picked && switchOn, () => false);
export function pickAssistant(next: boolean): void {
  if (picked === next) return;
  picked = next;
  tell();
}
