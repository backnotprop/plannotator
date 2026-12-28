/**
 * Open New message already filled in, from anywhere in the window: a thread name, the words, files, and who it goes
 * to. The person reads it and presses Send; nothing is sent for them. One small piece for every "ask an agent about
 * this" offer ("Animate it" in the agent icon dialog; the errors' "Ask an agent to look" next).
 *
 * A window event, as a failed clone's Change the URL is (`COMPOSE_CLONE_EVENT`), so a caller deep in a dialog needs no
 * prop threaded from App.tsx; App listens once (`useComposerOpener`) and opens compose (compose/ComposeDialog.tsx).
 */
import { useEffect, useRef } from 'react';
import type { ComposeHeld, ComposeRequest, ComposeSent } from './ComposeDialog';
import type { ComposeProjectRequest } from './model';
import type { DraftView } from '../api';
import type { MentionRef } from '../threadMentions';
import { makeSentCoordinator, type CoordinatorSentToast } from '../coordinator/makeSentCoordinator';

export interface ComposerPrefill {
  /** The new thread's name, as if the person had typed it. */
  subject?: string;
  /** The message's words. */
  body: string;
  /** Threads the message starts with, mentioned (the row menu's Mention in new thread), in place of `body`: a plain New message else. */
  mentions?: readonly MentionRef[];
  /** Files the message starts with (uploaded as a picked file is). */
  files?: readonly File[];
  /**
   * Who it goes to. `pick`: To opens on its own list, the agents running now and "New <agent> session" (the
   * launcher's own choice, with what it offers there). `new`: To reads "New <agent> session", the agent the person
   * started last. `{ session }`: that running agent. Default `pick`.
   */
  to?: 'pick' | 'new' | { session: string };
  /** The project the message is about (a project's icon): compose takes it as current, not the open thread's. */
  project?: ComposeProjectRequest['project'];
  /**
   * Told once the message is sent (its new thread): a plan's Send marks its comments sent and keeps the thread. Held
   * for another machine (`{ held }`, its outbox entry's key): it is told when that entry is delivered.
   */
  onSent?: (sent: ComposeSent | { held: ComposeHeld }) => void;
  /**
   * New coordinator (coordinator/coordinatorCompose.tsx): the Coordinator chip pressed; a Send sent with it pressed
   * makes the new thread a coordinator (coordinator/makeSentCoordinator.ts) and opens its chat.
   */
  coordinator?: true;
  /** A New message draft to reopen as it was (Send later's Edit), in place of the fields above. */
  draft?: DraftView;
}

export const OPEN_COMPOSER_EVENT = 'plannotator-inbox:open-composer';

/** Open New message filled in with `prefill`. */
export function openComposer(prefill: ComposerPrefill): void {
  window.dispatchEvent(new CustomEvent<ComposerPrefill>(OPEN_COMPOSER_EVENT, { detail: prefill }));
}

/**
 * The compose request a prefill opens (`lastAgent`: the agent the person started last, for `new`; `toast`: the
 * window's, for a New coordinator whose make failed after its Send).
 */
export function composeRequestOf(prefill: ComposerPrefill, lastAgent: string | null, toast: CoordinatorSentToast = () => {}): ComposeRequest {
  const to = prefill.to ?? 'pick';
  const told = prefill.onSent;
  const onSent = !prefill.coordinator
    ? told
    : (sent: ComposeSent | { held: ComposeHeld }) => {
        told?.(sent);
        if (!('held' in sent) && sent.coordinator) void makeSentCoordinator(sent.threadId, toast, sent.coordinatorScope, sent.coordinatorLinked, sent.madeCoordinator);
      };
  // A draft reopens as the Drafts page opens it: its own words, files, To and start.
  if (prefill.draft) return { body: prefill.draft.body, draft: prefill.draft, ...(onSent ? { onSent } : {}) };
  if (prefill.mentions?.length) return { mentions: prefill.mentions };
  return {
    body: prefill.body,
    ...(prefill.subject ? { threadName: prefill.subject } : {}),
    ...(prefill.files?.length ? { files: prefill.files } : {}),
    ...(to === 'pick' ? { pickTo: true } : to === 'new' ? { launch: { agent: lastAgent } } : { session: to.session }),
    ...(onSent ? { onSent } : {}),
    ...(prefill.project ? { project: prefill.project } : {}),
    ...(prefill.coordinator ? { coordinator: true } : {}),
  };
}

let windowToast: CoordinatorSentToast | undefined;
/** The window's toast (App's showToast, given to `useComposerOpener`): a kept New coordinator draft's Send says a failed make with it. */
export const composerToast: CoordinatorSentToast = (...args) => windowToast?.(...args);

/** App.tsx: open compose when anything asks (`open`: App's own openCompose; `toast`: its showToast). */
export function useComposerOpener(open: (request: ComposeRequest) => void, lastAgent: string | null, toast?: CoordinatorSentToast): void {
  const latest = useRef({ open, lastAgent, toast });
  latest.current = { open, lastAgent, toast };
  windowToast = toast;
  useEffect(() => {
    const onOpen = (event: Event) => {
      const prefill = (event as CustomEvent<ComposerPrefill>).detail;
      if (!prefill || typeof prefill.body !== 'string') return;
      latest.current.open(composeRequestOf(prefill, latest.current.lastAgent, (...args) => latest.current.toast?.(...args)));
    };
    window.addEventListener(OPEN_COMPOSER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_COMPOSER_EVENT, onOpen);
  }, []);
}
