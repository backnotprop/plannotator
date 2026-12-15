import { useEffect, useRef, type RefObject } from 'react';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';

/**
 * Asks and threads, linked: under the pointer or focus, a row of one list lights the rows it links in the other
 * (`data-co-linked`), and the list says which side steps back. One listener for the panel, writing only to the linked
 * rows: no row subscribes or redraws, so it costs the same with a thousand threads. A link folded away dims nothing.
 */
export function useAskLinks(root: RefObject<HTMLElement | null>, asks: readonly InboxCoordinatorAsk[]) {
  const at = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const threadsOf = new Map(asks.map((ask) => [ask.key, ask.threads ?? []]));
    const asksOf = new Map<string, string[]>();
    for (const [key, threads] of threadsOf) for (const thread of threads) asksOf.set(thread, [...(asksOf.get(thread) ?? []), key]);
    let lit: Element[] = [];
    const draw = () => {
      for (const row of lit) row.removeAttribute('data-co-linked');
      const ask = at.current?.dataset.coAsk;
      const thread = at.current?.querySelector<HTMLElement>('[data-co-row]')?.dataset.coRow;
      const links = ask !== undefined ? threadsOf.get(ask) : thread !== undefined ? asksOf.get(thread) : undefined;
      const attr = ask !== undefined ? 'data-co-row' : 'data-co-ask';
      lit = links?.length ? [...el.querySelectorAll(links.map((id) => `[${attr}="${CSS.escape(id)}"]`).join())] : [];
      for (const row of lit) row.setAttribute('data-co-linked', '');
      el.toggleAttribute('data-co-ask-links', ask !== undefined && lit.length > 0);
      el.toggleAttribute('data-co-thread-links', ask === undefined && lit.length > 0);
    };
    const show = (target: EventTarget | null) => {
      const row = target instanceof Element && el.contains(target) ? target.closest<HTMLElement>('.ib-co-li, [data-co-ask]') : null;
      if (row === at.current) return;
      at.current = row;
      draw();
    };
    const on = (event: Event) => show(event.target);
    const out = (event: FocusEvent) => show(event.relatedTarget);
    const leave = () => show(null);
    el.addEventListener('mouseover', on);
    el.addEventListener('mouseleave', leave);
    el.addEventListener('focusin', on);
    el.addEventListener('focusout', out);
    draw();
    return () => {
      el.removeEventListener('mouseover', on);
      el.removeEventListener('mouseleave', leave);
      el.removeEventListener('focusin', on);
      el.removeEventListener('focusout', out);
      for (const row of lit) row.removeAttribute('data-co-linked');
    };
  }, [root, asks]);
}
