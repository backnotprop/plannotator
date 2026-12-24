import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { INBOX_SEARCH_QUERY_MAX } from '@plannotator/core/inbox-search';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { openPersonMessage } from '../coordinator/PersonMessage';
import { shownFeed } from '../coordinator/floatingFoot';
import { formatCount } from '../format';
import { Icon } from '../icons';
import { isComposingKey } from '../shortcuts/guards';
import { inView } from '../thread/helpers';
import { capturePlace, landingBlock, restorePlace, type ThreadPlace } from '../threadPlace';
import { findInThread, type Found } from './findInThread';
import { markFinds, type FindMarks } from './findMarks';
import './find.css';

export interface FindPane {
  threadId: string;
  messages: readonly InboxMessageWire[];
  /** Earlier messages are still to be read (`loadHistory`). */
  partial: boolean;
  loadHistory?: () => Promise<unknown>;
  bodyRef: { readonly current: HTMLElement | null };
  /** Tells the messages the thread draws from the notes it does not. */
  drawnTest: () => (message: InboxMessageWire) => boolean;
  /** Opens a message that is folded; true when it was. */
  unfold: (id: string) => boolean;
  /** The folds as they are; called, they are so again. */
  keepFolds: () => () => void;
  stopHold: () => void;
}

/** After the last key, before the thread is asked, and before it moves: a word half typed opens nothing. */
const ASK_MS = 80;
const REST_MS = 260;
/** Under this width the field takes the whole bar. */
const WHOLE_BELOW = 760;
/** Kept clear of the view's edges, for the bar that floats there. */
const EDGE = 56;

/** The messages in the view, first to last. */
function inTheView(body: HTMLElement | null): string[] {
  if (!body) return [];
  return [...body.querySelectorAll<HTMLElement>('[data-message-article]')].filter((article) => inView(body, article)).map((article) => article.dataset.messageArticle!);
}

/** The hit to start on: one in the view already, else the first below it, else the last above. */
export function nearestHit(ids: readonly string[], order: ReadonlyMap<string, number>, seen: readonly string[]): string | null {
  const below = order.get(seen[seen.length - 1] ?? '') ?? 0;
  return ids.find((id) => seen.includes(id)) ?? ids.find((id) => (order.get(id) ?? -1) >= below) ?? ids[ids.length - 1] ?? null;
}

export function ThreadFind({ pane, fieldRef, onClose }: { pane: FindPane; fieldRef: RefObject<HTMLInputElement | null>; onClose: () => void }) {
  const [words, setWords] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const live = useRef(pane);
  live.current = pane;
  const barRef = useRef<HTMLDivElement>(null);
  const marks = useRef<FindMarks | null>(null);
  /** Where the person was before the first jump. */
  const origin = useRef<{ place: ThreadPlace | null; refold: () => void; unfolded: boolean; opened: Set<HTMLDetailsElement> } | null>(null);
  /** They clicked or typed in the thread since the last jump: closing leaves them there. */
  const stayed = useRef(false);
  /** The messages in view as the search opened, then the hit stepped to. */
  const from = useRef<readonly string[]>([]);
  const waiting = useRef<string | null>(null);
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The hit the thread last moved to. */
  const visited = useRef<string | null>(null);
  const q = words.trim();
  const last = pane.messages[pane.messages.length - 1]?.id;

  const order = useMemo(() => new Map(pane.messages.map((message, i) => [message.id, i])), [pane.messages]);
  const ids = useMemo(() => {
    if (!found?.ids.length) return [];
    const byId = new Map(pane.messages.map((message) => [message.id, message]));
    const drawn = live.current.drawnTest();
    return found.ids.filter((id) => {
      const message = byId.get(id);
      return message ? drawn(message) : live.current.partial;
    });
  }, [found, pane.messages, pane.partial]);
  const n = at === null ? -1 : ids.indexOf(at);

  useLayoutEffect(() => {
    fieldRef.current?.focus({ preventScroll: true });
    from.current = inTheView(live.current.bodyRef.current);
    // A coordinator's tab has its controls in the strip of tabs: that strip is the bar.
    const head = barRef.current?.closest<HTMLElement>('.ib-co-tabs') ?? barRef.current?.parentElement;
    if (!head) return;
    const fit = () => head.toggleAttribute('data-find-whole', head.clientWidth < WHOLE_BELOW);
    fit();
    const size = new ResizeObserver(fit);
    size.observe(head);
    return () => {
      size.disconnect();
      head.removeAttribute('data-find-whole');
    };
  }, []);

  useEffect(() => {
    const section = live.current.bodyRef.current?.parentElement;
    if (!section) return;
    const stay = (event: Event) => {
      const target = event.target as Node;
      if (target !== live.current.bodyRef.current && !barRef.current?.contains(target)) stayed.current = true;
    };
    section.addEventListener('pointerdown', stay, true);
    section.addEventListener('keydown', stay, true);
    return () => {
      section.removeEventListener('pointerdown', stay, true);
      section.removeEventListener('keydown', stay, true);
    };
  }, []);

  // `last`: a message that comes in meanwhile is searched too.
  useEffect(() => {
    if (!q) {
      setFound(null);
      return;
    }
    const asked = new AbortController();
    const timer = setTimeout(() => {
      findInThread(pane.threadId, q, () => live.current.messages, asked.signal).then((answer) => {
        if (!asked.signal.aborted) setFound(answer);
      }, () => {});
    }, ASK_MS);
    return () => {
      clearTimeout(timer);
      asked.abort();
    };
  }, [q, pane.threadId, last]);

  useEffect(() => {
    const body = live.current.bodyRef.current;
    if (!body || !found || ids.length === 0) return;
    const drawn = (marks.current = markFinds(body, found.terms, ids));
    return () => {
      drawn.stop();
      marks.current = null;
    };
  }, [found?.terms.join('\n'), ids.join('\n')]);
  useEffect(() => marks.current?.setNow(at), [at, found, ids]);

  const go = (id: string) => {
    clearTimeout(soon.current);
    visited.current = id;
    setAt(id);
    const { bodyRef, messages, loadHistory, unfold, keepFolds, stopHold } = live.current;
    const body = bodyRef.current;
    if (!body) return;
    waiting.current = messages.some((message) => message.id === id) ? null : id;
    if (waiting.current) return void loadHistory?.();
    origin.current ??= { place: capturePlace(body, null), refold: keepFolds(), unfolded: false, opened: new Set() };
    const { opened } = origin.current;
    stayed.current = false;
    stopHold();
    const land = () => {
      const article = body.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(id)}"]`);
      if (!article) return;
      const shut = [...article.querySelectorAll<HTMLDetailsElement>('details:not([open])')];
      openPersonMessage(article);
      const hit = marks.current?.read(article)[0];
      for (const details of shut) {
        if (hit && details.contains(hit.startContainer)) details.open = true;
        if (details.open) opened.add(details);
      }
      const word = hit?.getBoundingClientRect();
      const view = shownFeed(body);
      if (!word || word.height === 0) article.scrollIntoView({ block: landingBlock(body, article) });
      else if (word.top < view.top + EDGE || word.bottom > view.bottom - EDGE) body.scrollTop += word.top - view.top - (view.bottom - view.top) / 3;
    };
    if (unfold(id)) {
      origin.current.unfolded = true;
      requestAnimationFrame(() => requestAnimationFrame(land));
    } else land();
  };

  // A new answer: the count at once, the thread once the typing rests.
  useEffect(() => {
    clearTimeout(soon.current);
    const id = nearestHit(ids, order, from.current);
    setAt(id);
    if (id) soon.current = setTimeout(() => go(id), REST_MS);
    return () => clearTimeout(soon.current);
  }, [found?.q]);
  // A key pressed meanwhile: the rest starts again from its answer.
  useEffect(() => () => clearTimeout(soon.current), [q]);
  // The same words, another answer: the first message to match came in, or the one it was on is gone.
  useEffect(() => {
    if (ids.length > 0 && (at === null || !ids.includes(at))) setAt(nearestHit(ids, order, from.current));
  }, [ids]);
  useEffect(() => {
    if (waiting.current && order.has(waiting.current)) go(waiting.current);
  }, [order]);

  const step = (by: 1 | -1) => {
    if (ids.length === 0) return;
    // Enter before the thread has moved goes to the hit the count names, unless that one is in view already.
    const id = at && ids.includes(at) && visited.current !== at && !from.current.includes(at) ? at : ids[(Math.max(n, 0) + by + ids.length) % ids.length]!;
    from.current = [id];
    go(id);
  };
  const close = () => {
    const back = stayed.current ? null : origin.current;
    const body = live.current.bodyRef.current;
    if (back && body) {
      live.current.stopHold();
      // Every message drawn again: only when a fold changed.
      if (back.unfolded) flushSync(back.refold);
      for (const details of back.opened) details.open = false;
      if (back.place) restorePlace(body, back.place);
    }
    onClose();
  };

  const count = !q || !found ? '' : ids.length === 0 ? 'No matches' : `${formatCount(n + 1)} of ${formatCount(ids.length)}`;
  return (
    <div className="ib-find" ref={barRef} role="search" data-thread-find="" onKeyDown={(event) => {
      if (event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return;
      event.preventDefault();
      close();
    }}>
      <Icon name="search" size={15} />
      <input
        ref={fieldRef} type="text" value={words} maxLength={INBOX_SEARCH_QUERY_MAX} placeholder="Search this thread" aria-label="Search this thread"
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="search" dir="auto"
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
          event.preventDefault();
          step(event.shiftKey ? -1 : 1);
        }}
      />
      <span className="ib-find-n" role="status">{count}</span>
      <button type="button" className="ib-iconbtn" onClick={() => step(-1)} disabled={ids.length === 0} aria-label="Previous match"><Icon name="chevU" size={16} /></button>
      <button type="button" className="ib-iconbtn" onClick={() => step(1)} disabled={ids.length === 0} aria-label="Next match"><Icon name="chevD" size={16} /></button>
      <button type="button" className="ib-iconbtn" onClick={close} aria-label="Close search"><Icon name="x" size={16} /></button>
    </div>
  );
}
