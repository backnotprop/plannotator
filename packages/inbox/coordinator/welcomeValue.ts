import { useSyncExternalStore, type ReactNode } from 'react';
import type { InboxDraft } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadPaneProps } from '../thread/paneProps';
import { pickedWorkers, type Worker } from './workerChoices';

export type WelcomeValue = Omit<NonNullable<InboxDraft['coordinator_welcome']>, 'folded'>;

export function welcomeOf(c: InboxCoordinator): WelcomeValue {
  return { workers: c.settings?.workers, cloud: c.settings?.cloud, instructions: c.instructions?.text };
}

const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]!);

/** What the person changed on the card, as their message says it; null when they changed nothing. */
export function welcomeWords(before: WelcomeValue, next: WelcomeValue, ready: Worker[]): string | null {
  const lines: string[] = [];
  if (next.workers !== before.workers) {
    const now = pickedWorkers(ready, next.workers);
    const was = pickedWorkers(ready, before.workers);
    const used = ready.filter(now.has);
    if (ready.some((worker) => now.has(worker) !== was.has(worker))) {
      // Two computers offer the same agent: the computer is named only where it says which one.
      const twice = (worker: Worker) => ready.some((one) => one !== worker && one.name === worker.name);
      lines.push(used.length ? `Use ${listed(used.map((worker) => (twice(worker) ? `${worker.name} on ${worker.computer}` : worker.name)))}.` : 'Don’t start any agents for now.');
    }
  }
  if (next.cloud && next.cloud !== before.cloud) {
    const places = next.cloud.providers.map((one) => (one === 'boat' ? 'boat' : 'Conductor'));
    lines.push([places.length ? `Use ${listed(places)} for cloud agents.` : 'Don’t use cloud agents.', next.cloud.rule.trim()].filter(Boolean).join(' '));
  }
  const said = next.instructions?.trim() ?? '';
  if (said !== (before.instructions?.trim() ?? '')) lines.push(said || 'Forget my earlier instructions.');
  return lines.length ? lines.join('\n\n') : null;
}

export interface WelcomeDraft {
  before: WelcomeValue;
  value: WelcomeValue;
}
/** The card changed and not sent yet, by coordinator: it is there again when the person comes back to the chat. */
export const welcomeDrafts = new Map<string, WelcomeDraft>();

/** The changed card in a chat, for that chat's Send: `save` keeps it, `words` says it. None while nothing is changed. */
export interface PendingWelcome {
  save: () => Promise<void>;
  words: string;
}
const pending = new Map<string, PendingWelcome>();
const heard = new Set<() => void>();
export const pendingWelcome = {
  get: (thread: string) => pending.get(thread),
  set(thread: string, one: PendingWelcome) {
    const said = pending.get(thread)?.words;
    pending.set(thread, one);
    if (said !== one.words) for (const tell of heard) tell();
  },
  delete(thread: string) {
    if (pending.delete(thread)) for (const tell of heard) tell();
  },
};
const subscribe = (tell: () => void) => {
  heard.add(tell);
  return () => void heard.delete(tell);
};
/** The changed card's words, or null: while there are any, the chat's Send has something to send. */
export function useWelcomeWords(thread: string): string | null {
  return useSyncExternalStore(subscribe, () => pending.get(thread)?.words ?? null, () => null);
}
/** A press of the chat's Send with nothing in the box: what they changed on the card is their message. */
export function welcomeIntoBox(thread: string, boxWords: () => string, box: { set: (words: string) => void }): void {
  const words = pending.get(thread)?.words;
  if (words && !boxWords()) box.set(words);
}

/** A coordinator's first message after the message it follows; the start with no goal is not drawn. */
export function withFirstCard(first: ThreadPaneProps['firstCard'], id: string, drawn: ReactNode[]): ReactNode[] {
  if (first?.after !== id && first?.hides !== id) return drawn;
  return [...(first.hides === id ? [] : drawn), ...(first.after === id ? [first.card] : [])];
}
