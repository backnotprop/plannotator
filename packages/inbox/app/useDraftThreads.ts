/**
 * Draft threads (compose/draftThreads.ts): the window's side. While "New threads as drafts" is on, an ordinary New
 * message on a computer opens in the thread pane under its draft's id instead of in the dialog; the window draws the
 * form once for the dialog (if one is open) and once for each pane that shows a draft (`hosts`).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { inboxId } from '@plannotator/core/inbox-types';
import type { DraftView } from '../api';
import type { ComposeDialogProps, ComposeRequest } from '../compose/dialogProps';
import { goesBeside, seated, useSeats, type ComposeBeside } from '../compose/draftThreads';
import type { Route } from './route';
import { writeRoute } from './writeRoute';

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
}

export function useDraftThreads(input: DraftThreadsInput) {
  const seats = useSeats();
  const latest = useRef(input);
  latest.current = input;
  const [, redraw] = useState(0);
  const [held] = useState(() => ({
    /** What each open draft was opened with: its form keeps it while the pane shows it. */
    asked: new Map<string, Asked>(),
    /** Drafts whose last words are on their way to the Inbox: opened again, they wait for them. */
    leaving: new Set<string>(),
    /** The last save of each draft written here (null: deleted again). */
    saved: new Map<string, DraftView | null>(),
  }));

  const open = (request: ComposeRequest): boolean => {
    const { on, phone, routeRef, go, current } = latest.current;
    if (!on || phone || !goesBeside(request)) return false;
    const id = request.draft?.id ?? inboxId('drf');
    // Already open in a pane: what is written there stands.
    if (!seated(id) && !held.leaving.has(id)) held.asked.set(id, { request, current, done: false });
    const now = routeRef.current;
    // The list keeps the project, machine, agent or tag it shows, as opening a thread's row does.
    const list = now.page === 'inbox' ? { project: now.project, machine: now.machine, agent: now.agent, tag: now.tag } : { project: null };
    go({ ...list, page: 'inbox', thread: id });
    return true;
  };

  /** The words are the Inbox's now: the drafts list says so at once, before the read that follows. */
  const settled = (id: string) => {
    held.leaving.delete(id);
    const draft = held.saved.get(id);
    held.saved.delete(id);
    if (draft !== undefined) latest.current.setDrafts((all) => [...(draft ? [draft] : []), ...all.filter((d) => d.id !== id)]);
    void latest.current.refreshDrafts();
    redraw((n) => n + 1);
  };

  const besideOf = (id: string, seat: HTMLElement, asked: Asked): ComposeBeside => ({
    draftId: id,
    seat,
    current: asked.current,
    onDraft: (draft) => void held.saved.set(id, draft),
    onLeft: (saving) => {
      held.leaving.add(id);
      void saving.then(() => settled(id));
    },
    done: () => asked.done,
    close: () => {
      asked.done = true;
      const now = latest.current.routeRef.current;
      if (now.thread === id) latest.current.close({ ...now, thread: null, file: null });
      else redraw((n) => n + 1);
    },
    became: (threadId) => {
      asked.done = true;
      const now = latest.current.routeRef.current;
      if (now.thread !== id) {
        redraw((n) => n + 1);
        return false;
      }
      writeRoute({ ...now, thread: threadId, file: null }, { replace: true });
      return true;
    },
  });

  /** What this pane's form opens with. Null while it is not known: the drafts not read yet (a reload), or a save on its way. */
  const askedOf = (id: string): Asked | null => {
    const before = held.asked.get(id);
    if (before) return before;
    if (input.drafts === null || held.leaving.has(id)) return null;
    const draft = input.drafts.find((d) => d.id === id);
    const asked = { request: draft ? { draft } : {}, current: input.current, done: false };
    held.asked.set(id, asked);
    held.saved.delete(id);
    return asked;
  };

  // A draft no pane shows any more opens from what the Inbox holds of it next time, never from how it began here.
  const shown = useRef(seats);
  if (shown.current !== seats) {
    for (const id of shown.current.keys()) if (!seats.has(id)) held.asked.delete(id);
    shown.current = seats;
  }

  // A form that ended in a pane beside the one the person is in (or whose thread another pane shows) takes its pane along.
  useEffect(() => {
    const over = [...seats.keys()].filter((id) => held.asked.get(id)?.done && input.routeRef.current.thread !== id);
    if (over.length > 0) input.closePanes?.(over);
  });

  const hosts = (dialog: ComposeRequest | null): ComposeHost[] => [
    ...(dialog ? [{ key: 'dialog', request: dialog, beside: null }] : []),
    ...[...seats].flatMap(([id, seat]) => {
      const asked = askedOf(id);
      return asked ? [{ key: id, request: asked.request, beside: besideOf(id, seat, asked) }] : [];
    }),
  ];

  return { open, hosts };
}
