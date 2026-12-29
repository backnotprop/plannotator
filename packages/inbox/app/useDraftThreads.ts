/**
 * Draft threads (compose/draftThreads.ts): the window's side. While "New threads as drafts" is on, an ordinary New
 * message on a computer opens in the thread pane under its draft's id instead of in the dialog; the window draws the
 * form once for the dialog (if one is open) and once for each pane that shows a draft (`hosts`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { inboxId } from '@plannotator/core/inbox-types';
import type { DraftView } from '../api';
import type { ComposeDialogProps, ComposeRequest } from '../compose/dialogProps';
import { goesBeside, useSeats, type ComposeBeside } from '../compose/draftThreads';
import type { Route } from './route';
import { writeRoute } from './writeRoute';
import { DRAFTS_REFRESH_MS } from './constants';
import { heldToast } from '../compose/draftThreadToasts';
import { setHeldForm } from '../compose/heldForms';
import type { InboxToastModel, ToastShown } from '../components/Toast';
import { threadTabNow } from '../threadTab';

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
  showToast: (toast: Omit<InboxToastModel, 'id'>) => ToastShown;
  dismissToast: (id: number) => void;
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
  /** The toast that says why it is held: it goes as the form is open again, or gone. */
  told: ToastShown;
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
    /** The thread each draft sent here became: Back to where it was written shows that thread. */
    sent: new Map<string, string>(),
  }));
  const ask = (id: string, request: ComposeRequest, current: ComposeDialogProps['current']): Asked => {
    const asked = { request, current, done: false, place: placeOf(), away: false, listed: false, told: undefined };
    held.asked.set(id, asked);
    held.sent.delete(id);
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
    const id = request.draft?.id ?? inboxId('drf');
    // Already written in, in a pane or away: that form comes back as it is, a Send on its way included, whatever the
    // switch or the window's width say by now. A copy of it could send the same words again.
    if (!held.asked.has(id)) {
      // A thread's own tab shows that thread only: the dialog opens over it.
      if (!on || phone || threadTabNow() || !goesBeside(request)) return false;
      ask(id, request, current);
    }
    show(id);
    return true;
  };

  const untell = (asked: Asked) => {
    if (asked.told) latest.current.dismissToast(asked.told);
    asked.told = undefined;
  };
  /** The form has nothing left to do: it goes. */
  const drop = (id: string, asked: Asked) => {
    if (held.asked.get(id) !== asked) return;
    held.asked.delete(id);
    asked.place.remove();
    setHeldForm(id, null);
    untell(asked);
    redraw((n) => n + 1);
  };

  const besideOf = (id: string, asked: Asked): ComposeBeside => ({
    draftId: id,
    seat: asked.place,
    current: asked.current,
    away: asked.away,
    removed: asked.listed && input.drafts !== null && !input.drafts.some((draft) => draft.id === id),
    // The drafts list says so at once, before the next read of it.
    onDraft: (draft) => latest.current.setDrafts((all) => [...(draft ? [draft] : []), ...all.filter((d) => d.id !== id)]),
    onLeft: () => {
      if (asked.away) drop(id, asked);
      void latest.current.refreshDrafts();
    },
    onHeld: (row, why, say) => {
      setHeldForm(id, row, why);
      if (!why) untell(asked);
      else if (say) asked.told = latest.current.showToast(heldToast(why, () => show(id)));
      if (why) void latest.current.refreshDrafts();
    },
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
      held.sent.set(id, threadId);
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
  // while the drafts are not read yet (a reload), or once it was sent (below). In place as it is drawn, so the form's own focus finds it on the page.
  const back: Asked[] = [];
  for (const [id, seat] of seats) {
    const asked = held.asked.get(id) ?? (input.drafts === null || held.sent.has(id) ? null : ask(id, draftRequest(input.drafts.find((d) => d.id === id)), input.current));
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

  // Back to a draft that was sent as the person was elsewhere: the thread it became takes its place in the history.
  useLayoutEffect(() => {
    const now = input.routeRef.current;
    const became = now.thread && !held.asked.has(now.thread) ? held.sent.get(now.thread) : undefined;
    if (became) writeRoute({ ...now, thread: became, file: null }, { replace: true });
  });

  // A form that ended in a pane beside the one the person is in (or whose thread another pane shows) takes its pane along.
  useEffect(() => {
    const over = [...seats.keys()].filter((id) => held.asked.get(id)?.done && input.routeRef.current.thread !== id);
    if (over.length > 0) input.closePanes?.(over);
  });

  // Another window may send or delete a draft: nothing tells this one, so the list is read again while a form of one is here.
  const watching = held.asked.size > 0;
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => void latest.current.refreshDrafts(), DRAFTS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [watching]);

  // The forms go with the window, and their rows with them.
  useEffect(() => () => [...held.asked.keys()].forEach((id) => setHeldForm(id, null)), [held]);

  const hosts = (dialog: ComposeRequest | null): ComposeHost[] => [
    ...(dialog ? [{ key: 'dialog', request: dialog, beside: null }] : []),
    ...[...held.asked].flatMap(([id, asked]) => (asked.away || seats.has(id) ? [{ key: id, request: asked.request, beside: besideOf(id, asked) }] : [])),
  ];

  /** The person deleted the draft (the Drafts page, a row): its form goes with it, a file still coming in included. */
  const discard = (id: string) => {
    const asked = held.asked.get(id);
    if (asked) besideOf(id, asked).close();
  };

  return { open, hosts, discard };
}

const draftRequest = (draft: DraftView | undefined): ComposeRequest => (draft ? { draft } : {});
