import { useLayoutEffect, useState, type FocusEvent, type MouseEvent, type RefObject } from 'react';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';

/** A row's name here, also its `data-co-link`: `ask:<key>` or `thread:<id>`. */
const askRow = (key: string) => `ask:${key}`;
const threadRow = (id: string) => `thread:${id}`;

/**
 * Asks and threads, linked: the row under the pointer or focus lights the rows it links in the other list
 * (`data-co-linked`), and the panel says which list steps back. Drawn rows register by name, so a hover looks up only
 * its own links and no row redraws, however many there are. A link that is folded away dims nothing; one a long list
 * has not drawn (`VisibleRows.tsx`) is there all the same: the rest steps back, and it lights as it is drawn.
 */
function createAskLinks() {
  const rows = new Map<string, HTMLElement>();
  const lists = new Set<(name: string) => boolean>();
  let links = new Map<string, string[]>();
  let panel: HTMLElement | null = null;
  let pointer: string | null = null;
  let focus: string | null = null;
  /** The one that moved last leads; when it leaves, the other still shows. */
  let focusLeads = false;
  let wanted = new Set<string>();
  let lit: HTMLElement[] = [];

  const draw = () => {
    for (const row of lit) row.removeAttribute('data-co-linked');
    const from = focusLeads ? focus ?? pointer : pointer ?? focus;
    wanted = new Set(from ? links.get(from) : undefined);
    lit = [...wanted].flatMap((name) => rows.get(name) ?? []);
    for (const row of lit) row.setAttribute('data-co-linked', '');
    const shown = lit.length > 0 || [...wanted].some((name) => [...lists].some((has) => has(name)));
    panel?.toggleAttribute('data-co-ask-links', shown && !!from?.startsWith('ask:'));
    panel?.toggleAttribute('data-co-thread-links', shown && !!from?.startsWith('thread:'));
  };
  const nameAt = (target: EventTarget | null) => (target instanceof Element && target.closest<HTMLElement>('[data-co-link]')?.dataset.coLink) || null;
  const point = (name: string | null) => {
    if (name === pointer) return;
    pointer = name;
    focusLeads = false;
    draw();
  };

  const listed = (nameOf: (id: string) => string) => (has: (id: string) => boolean) => {
    const prefix = nameOf('');
    const holds = (name: string) => name.startsWith(prefix) && has(name.slice(prefix.length));
    lists.add(holds);
    return () => void lists.delete(holds);
  };

  return {
    /** An open list that leaves rows out says which it holds. */
    asksListed: listed(askRow),
    threadsListed: listed(threadRow),
    read(el: HTMLElement | null, asks: readonly InboxCoordinatorAsk[]) {
      panel = el;
      links = new Map();
      for (const ask of asks) {
        if (!ask.threads) continue;
        links.set(askRow(ask.key), ask.threads.map(threadRow));
        for (const thread of ask.threads) {
          const to = links.get(threadRow(thread));
          if (to) to.push(askRow(ask.key));
          else links.set(threadRow(thread), [askRow(ask.key)]);
        }
      }
      draw();
    },
    add(name: string, el: HTMLElement) {
      rows.set(name, el);
      if (wanted.has(name)) draw();
      return () => {
        if (rows.get(name) !== el) return;
        rows.delete(name);
        const led = name === pointer || name === focus;
        if (name === pointer) pointer = null;
        if (name === focus) focus = null;
        if (led || wanted.has(name)) draw();
      };
    },
    handlers: {
      onMouseOver: (event: MouseEvent) => point(nameAt(event.target)),
      onMouseLeave: () => point(null),
      onFocus: (event: FocusEvent) => {
        focus = nameAt(event.target);
        focusLeads = true;
        draw();
      },
      onBlur: () => {
        focus = null;
        draw();
      },
    },
  };
}
export type AskLinks = ReturnType<typeof createAskLinks>;

/** One per Threads panel: spread its `handlers` on the panel. */
export function useAskLinks(panel: RefObject<HTMLElement | null>, asks: readonly InboxCoordinatorAsk[]): AskLinks {
  const [links] = useState(createAskLinks);
  useLayoutEffect(() => links.read(panel.current, asks), [links, panel, asks]);
  return links;
}

/** Registers a drawn row; returns its `data-co-link`, for the element the pointer is over. */
export function useLinkRow(links: AskLinks, kind: 'ask' | 'thread', id: string, row: RefObject<HTMLElement | null>): string {
  const name = kind === 'ask' ? askRow(id) : threadRow(id);
  useLayoutEffect(() => (row.current ? links.add(name, row.current) : undefined), [links, name, row]);
  return name;
}
