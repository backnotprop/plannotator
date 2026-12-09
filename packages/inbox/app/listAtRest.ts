/**
 * The list at rest (feedback row 93): nobody is using it, so news goes straight in instead of waiting behind
 * "N new · Show". The owner's rule stays: the list never moves under a pointer or a reader. It is decided as a list
 * read lands (App's `refreshList` adopts it then), and once more when the window comes back from the background
 * (`useTakeHeldOnReturn`). A pointer leaving the list never brings in what is held.
 */
import { useEffect, useRef } from 'react';
import { aLayerShows, listPlaceOf } from './useListView';
import type { Route } from './route';

export interface ListRest {
  /** An Inbox list is the main view: no thread, file or Board card open over or beside it. */
  listMain: boolean;
  /** The rows' scroll (`.ib-lbody`): at rest only at the top. */
  scrollTop: number;
  /** The pointer is over the list column. Never on a device without hover (a finger leaves no pointer behind). */
  pointerOver: boolean;
  /** The list is picking rows (rowPicks.ts). */
  picking: boolean;
  /** A menu, dialog or popover shows (useListView.ts `aLayerShows`). */
  layer: boolean;
  /** Keyboard focus is in the rows. */
  focusInRows: boolean;
  /** A pull to refresh is under way on a phone (pullRefresh.ts): a finger is on the list. */
  pulling: boolean;
}

/** Nobody is using the list: every condition at rest at once. */
export function listAtRest(rest: ListRest): boolean {
  return rest.listMain && rest.scrollTop < 1 && !rest.pointerOver && !rest.picking && !rest.layer && !rest.focusInRows && !rest.pulling;
}

const hovered = (el: Element): boolean => {
  try {
    return el.matches(':hover');
  } catch {
    return false;
  }
};

/** The list as it is now, read from the page. */
export function readListRest(route: Route, doc: Document = document): ListRest {
  // The list column on screen, not a Settings preview of it (ListLookIntro.tsx, aria-hidden).
  const column = doc.querySelector<HTMLElement>('.ib-listcol:not([aria-hidden="true"])');
  const body = column?.querySelector<HTMLElement>('.ib-lbody') ?? null;
  const hoverless = typeof matchMedia === 'function' && matchMedia('(hover: none)').matches;
  const active = doc.activeElement;
  return {
    listMain: listPlaceOf(route) !== null && !route.thread && !route.file,
    scrollTop: body?.scrollTop ?? 0,
    pointerOver: !hoverless && column !== null && hovered(column),
    picking: column?.hasAttribute('data-picking') ?? false,
    layer: aLayerShows(),
    focusInRows: body !== null && active !== null && body.contains(active),
    pulling: column?.querySelector('[data-pull-indicator][data-state]') != null,
  };
}

/** The list at rest now, for the route on screen. */
export const listAtRestNow = (route: Route): boolean => listAtRest(readListRest(route));

/**
 * Back from the background (the tab shown again, the window focused): what waits behind "N new" comes in when the
 * list is at rest then. Nothing else releases it here: no pointer or focus moving inside the page.
 */
export function useTakeHeldOnReturn(held: boolean, route: Route, take: () => void): void {
  const now = useRef({ held, route, take });
  now.current = { held, route, take };
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || !now.current.held || !listAtRestNow(now.current.route)) return;
      now.current.take();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
}
