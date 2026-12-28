/**
 * Draft threads (compose/draftThreads.ts): the window's side. While "New threads as drafts" is on, an ordinary New
 * message on a computer opens in the thread pane under its draft's id instead of in the dialog; the window draws the
 * form once for the dialog (if one is open) and once for each pane that shows a draft (`hosts`).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { inboxId } from '@plannotator/core/inbox-types';
import type { DraftView } from '../api';
import type { ComposeDialogProps, ComposeRequest } from '../compose/dialogProps';
import { goesBeside, useSeats, type ComposeBeside } from '../compose/draftThreads';
import type { Route } from './route';
import { writeRoute } from './writeRoute';
import { DRAFTS_REFRESH_MS } from './constants';
import { AWAY_TOAST_MS, notSavedToast, notSentToast } from '../compose/draftThreadToasts';
import type { InboxToastModel } from '../components/Toast';

export interface DraftThreadsInput {
  /** The switch, once the settings are read. */
  on: boolean;
  phone: boolean;
  /** The window's one drafts list (null: not read yet). */
  drafts: readonly DraftView[] | null;
  routeRef: RefObject<Route>;
  go: (route: Route) => void;
  close: (route: Route) => void;
  /** The project the person is looking at (App's `composeCurrent`). */
  current: ComposeDialogProps['current'];
  setDrafts: (change: (drafts: DraftView[]) => DraftView[]) => void;
  refreshDrafts: () => Promise<unknown>;
  showToast: (toast: Omit<InboxToastModel, 'id'>, ms: number) => void;
  /** Close the panes that show these beside others (panes/useRoutePanes.ts); null while the window shows one pane. */
  closePanes: ((threads: readonly string[]) => void) | null;
}

/** One drawing of New message's form: the dialog's (`beside` null), or a pane's. */
export interface ComposeHost {
  key: string;
  request: ComposeRequest;
  beside: ComposeBeside | null;
}

interface Asked {
  /** The form ended itself (sent, kept or deleted): nothing of it is saved on its way out. */
  done: boolean;
  request: ComposeRequest;
  current: ComposeDialogProps['current'];
  /** The form's own element: it moves into the pane that shows the draft, and off the page as another thread opens. */
  place: HTMLElement;
  /** Another thread took the pane: the form is off the page until nothing of it can be lost. */
  away: boolean;
  /** The drafts list held it: gone from there, another window sent or deleted it. */
  listed: boolean;
}

const placeOf = (): HTMLElement => {
  const place = document.createElement('div');
  place.className = 'ib-dtplace';
  return place;
};

export function useDraftThreads(input: DraftThreadsInput) {
  const seats = useSeats();
  const latest = useRef(input);
  latest.current = input;
  const [, redraw] = useState(0);
  const [held] = useState(() => ({
    /** Each form there is, by draft: in a pane, or away (a Send, an upload or a save not done yet, words not taken). */
    asked: new Map<string, Asked>(),
    /** The last save of each draft written here (null: deleted again). */
    saved: new Map<string, DraftView | null>(),
  }));
  const ask = (id: string, request: ComposeRequest, current: ComposeDialogProps['current']): Asked => {
    const asked = { request, current, done: false, place: placeOf(), away: false, listed: false };
    held.asked.set(id, asked);
    held.saved.delete(id);
    return asked;
  };

  const show = (id: string) => {
    const { routeRef, go } = latest.current;
    const now = routeRef.current;
    // The list keeps the project, machine, agent or tag it shows, as opening a thread's row does.
    const list = now.page === 'inbox' ? { project: now.project, machine: now.machine, agent: now.agent, tag: now.tag } : { project: null };
    go({ ...list, page: 'inbox', thread: id });
  };
  const open = (request: ComposeRequest): boolean => {
    const { on, phone, current } = latest.current;
    if (!on || phone || !goesBeside(request)) return false;
    const id = request.draft?.id ?? inboxId('drf');
    // Already written in, in a pane or away: that form comes back as it is, a Send on its way included.
    if (!held.asked.has(id)) ask(id, request, current);
    show(id);
    return true;
  };

  /** The form has nothing left to do: it goes. */
  const drop = (id: string, asked: Asked) => {
    if (held.asked.get(id) !== asked) return;
    held.asked.delete(id);
    asked.place.remove();
    redraw((n) => n + 1);
  };

  const besideOf = (id: string, asked: Asked): ComposeBeside => ({
    draftId: id,
    seat: asked.place,
    current: asked.current,
    away: asked.away,
    removed: asked.listed && input.drafts !== null && !input.drafts.some((draft) => draft.id === id),
    onDraft: (draft) => void held.saved.set(id, draft),
    onLeft: () => {
      if (asked.away) drop(id, asked);
      // The words are the Inbox's now: the drafts list says so at once, before the read that follows.
      const draft = held.saved.get(id);
      held.saved.delete(id);
      if (draft !== undefined) latest.current.setDrafts((all) => [...(draft ? [draft] : []), ...all.filter((d) => d.id !== id)]);
      void latest.current.refreshDrafts();
    },
    onUnsaved: (reason) => latest.current.showToast(notSavedToast(reason, () => show(id)), AWAY_TOAST_MS),
    onRefused: (reason) => latest.current.showToast(notSentToast(reason, () => show(id)), AWAY_TOAST_MS),
    done: () => asked.done,
    close: () => {
      asked.done = true;
      const now = latest.current.routeRef.current;
      if (now.thread === id) latest.current.close({ ...now, thread: null, file: null });
      else redraw((n) => n + 1);
      if (asked.away) drop(id, asked);
    },
    became: (threadId) => {
      asked.done = true;
      const now = latest.current.routeRef.current;
      if (asked.away) drop(id, asked);
      if (now.thread !== id) {
        redraw((n) => n + 1);
        return false;
      }
      writeRoute({ ...now, thread: threadId, file: null }, { replace: true });
      return true;
    },
  });

  // Each pane that shows a draft has its form: one there is already, else a new one from what the Inbox holds. Null
  // while the drafts are not read yet (a reload). In place as it is drawn, so the form's own focus finds it on the page.
  const back: Asked[] = [];
  for (const [id, seat] of seats) {
    const asked = held.asked.get(id) ?? (input.drafts === null ? null : ask(id, draftRequest(input.drafts.find((d) => d.id === id)), input.current));
    if (!asked) continue;
    if (asked.place.parentNode !== seat) seat.appendChild(asked.place);
    if (asked.away) back.push(asked);
    asked.away = false;
  }
  const shown = useRef(seats);
  if (shown.current !== seats) {
    for (const id of shown.current.keys()) {
      const asked = held.asked.get(id);
      if (!asked || seats.has(id)) continue;
      asked.place.remove();
      if (asked.done) held.asked.delete(id);
      else asked.away = true;
    }
    shown.current = seats;
  }
  if (input.drafts) for (const draft of input.drafts) if (held.asked.has(draft.id)) held.asked.get(draft.id)!.listed = true;
  useEffect(() => {
    for (const asked of back) asked.place.querySelector<HTMLElement>('[data-compose-text] textarea')?.focus();
  });

  // A form that ended in a pane beside the one the person is in (or whose thread another pane shows) takes its pane along.
  useEffect(() => {
    const over = [...seats.keys()].filter((id) => held.asked.get(id)?.done && input.routeRef.current.thread !== id);
    if (over.length > 0) input.closePanes?.(over);
  });

  // Another window may send or delete an open draft: nothing tells this one, so the list is read again while one is open.
  const watching = seats.size > 0;
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void latest.current.refreshDrafts(), DRAFTS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [watching]);

  const hosts = (dialog: ComposeRequest | null): ComposeHost[] => [
    ...(dialog ? [{ key: 'dialog', request: dialog, beside: null }] : []),
    ...[...held.asked].flatMap(([id, asked]) => (asked.away || seats.has(id) ? [{ key: id, request: asked.request, beside: besideOf(id, asked) }] : [])),
  ];

  return { open, hosts };
}

const draftRequest = (draft: DraftView | undefined): ComposeRequest => (draft ? { draft } : {});
