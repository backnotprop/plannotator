/**
 * The thread's tick rail: one short tick per entry (thread/tickEntries.ts) in the white band between the messages
 * and the thread pane's right edge, centred in it. The pointer on the rail (or focus on a tick) grows the ticks
 * inward toward the messages, the one under it longest, and shows ONE small card beside it for that entry. A click
 * (or Enter, Space) jumps to the message, unfolding it first (Thread's jumpTo). The tick in the accent colour is
 * where the person is: the last entry whose top passed the reading line, or the one they jumped to.
 *
 * Computers only: Thread mounts it with no file open beside or over the thread, not on a phone, not in Artifacts,
 * and it draws nothing for fewer than two entries. One Tab stop: arrow keys move between the ticks.
 * Sizes are read when the thread's box changes, never per message on a scroll: an IntersectionObserver says which
 * entries' tops passed the line, as the thread's seen-on-sight watch does.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { JumpTarget } from '../components/ReplacedQuestion';
import { atEnd } from '../seenOnSight';
import { mergeTicks, mergedWords, railLayout, threadTickEntries, tickLength, TICK_REST, type Tick } from '../thread/tickEntries';

/** The reading line, under the thread's top: an entry whose top passed it is where the person is. */
const READ_LINE = 80;
/** Kept clear above and below the ticks, and between a grown tick and the text. */
const RAIL_EDGE = 16;
const TEXT_GAP = 2;
/** The card's gap to the ticks, and to the top and bottom of the thread. */
const CARD_GAP = 8;

interface Box { top: number; height: number; right: number; pad: number }

function measure(body: HTMLElement): Box | null {
  const pane = body.offsetParent as HTMLElement | null;
  if (!pane || body.clientHeight <= 0) return null;
  const style = getComputedStyle(body);
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderRight = parseFloat(style.borderRightWidth) || 0;
  const scrollbar = Math.max(0, body.offsetWidth - body.clientWidth - borderLeft - borderRight);
  // From the pane's right edge to the body's inner right edge (its padding box: the band's right side).
  const right = pane.clientWidth - (body.offsetLeft + body.offsetWidth) + borderRight + scrollbar;
  return { top: body.offsetTop + body.clientTop, height: body.clientHeight, right, pad: parseFloat(style.paddingRight) || 0 };
}

export function ThreadTickRail({ messages, bodyRef, onJump }: { messages: readonly InboxMessageWire[]; bodyRef: RefObject<HTMLDivElement | null>; onJump: (target: JumpTarget) => void }) {
  const entries = useMemo(() => threadTickEntries(messages), [messages]);
  const [box, setBox] = useState<Box | null>(null);
  const { pitch, slots } = railLayout(entries.length, Math.max(0, (box?.height ?? 0) - 2 * RAIL_EDGE));
  const ticks = useMemo(() => mergeTicks(entries, slots), [entries, slots]);
  const [spied, setSpied] = useState<string | null>(null);
  const [jumped, setJumped] = useState<string | null>(null);
  const [pointer, setPointer] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [stop, setStop] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const navRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const uid = useId();

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const update = () => setBox((was) => {
      const now = measure(body);
      return was && now && was.top === now.top && was.height === now.height && was.right === now.right && was.pad === now.pad ? was : now;
    });
    update();
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    resized?.observe(body);
    window.addEventListener('resize', update);
    return () => { resized?.disconnect(); window.removeEventListener('resize', update); };
  }, [bodyRef]);

  // Where the person is: the entries whose tops are above the reading line (an observer, no reads on a scroll),
  // the last one at the end of the thread.
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const watchRef = useRef<{ io: IntersectionObserver; seen: Map<string, Element> } | null>(null);
  const height = box?.height ?? 0;
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || height <= 0 || typeof IntersectionObserver !== 'function') return;
    const above = new Set<string>();
    const decide = () => {
      const list = entriesRef.current;
      let last = atEnd(body) ? list.length - 1 : -1;
      for (let i = list.length - 1; last < 0 && i >= 0; i--) if (above.has(list[i]!.id)) last = i;
      setSpied(list[Math.max(0, last)]?.id ?? null);
    };
    const io = new IntersectionObserver((records) => {
      for (const r of records) {
        const id = r.target.getAttribute('data-message-article');
        if (id && r.isIntersecting) above.add(id);
        else if (id) above.delete(id);
      }
      decide();
    }, { root: body, rootMargin: `100000px 0px ${-Math.max(0, height - READ_LINE)}px 0px`, threshold: 0 });
    watchRef.current = { io, seen: new Map() };
    let wasEnd = atEnd(body);
    const scrolled = () => { const end = atEnd(body); if (end !== wasEnd) { wasEnd = end; decide(); } };
    body.addEventListener('scroll', scrolled, { passive: true });
    return () => { io.disconnect(); watchRef.current = null; body.removeEventListener('scroll', scrolled); };
  }, [bodyRef, height]);
  // After every draw: watch the entries' articles drawn now (a fold opening draws more of them).
  useEffect(() => {
    const watch = watchRef.current;
    const body = bodyRef.current;
    if (!watch || !body) return;
    const ids = new Set(entries.map((e) => e.id));
    const drawn = new Map<string, Element>();
    for (const el of body.querySelectorAll(':scope > [data-message-article]')) {
      const id = el.getAttribute('data-message-article');
      if (id && ids.has(id)) drawn.set(id, el);
    }
    for (const [id, el] of watch.seen) if (drawn.get(id) !== el) { watch.io.unobserve(el); watch.seen.delete(id); }
    for (const [id, el] of drawn) if (!watch.seen.has(id)) { watch.io.observe(el); watch.seen.set(id, el); }
  });
  // A jump's tick stays the accent one until the person moves the thread themselves.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || jumped === null) return;
    const release = () => setJumped(null);
    const kinds = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const kind of kinds) body.addEventListener(kind, release, { passive: true });
    return () => { for (const kind of kinds) body.removeEventListener(kind, release); };
  }, [bodyRef, jumped]);

  const active = pointer ?? (dismissed ? null : focused);
  const shownTick = active === null ? null : (ticks[active] ?? null);
  const at = (id: string | null) => (id === null ? -1 : ticks.findIndex((t) => t.entries.some((e) => e.id === id)));
  const current = at(jumped ?? spied);
  const tabStop = Math.min(stop ?? Math.max(0, current), ticks.length - 1);
  const railHeight = ticks.length * pitch;
  const tickInset = box ? box.pad / 2 - TICK_REST / 2 : 0;
  const longest = box ? box.pad - TEXT_GAP - tickInset : TICK_REST;

  // The card beside its tick, shifted to stay inside the thread's view (measured once per tick shown).
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !box || active === null) return;
    const centre = box.top + box.height / 2 - railHeight / 2 + (active + 0.5) * pitch;
    const top = Math.min(Math.max(centre - card.offsetHeight / 2, box.top + CARD_GAP), box.top + box.height - CARD_GAP - card.offsetHeight);
    card.style.top = `${Math.max(box.top + CARD_GAP, top)}px`;
  }, [active, box, pitch, railHeight]);

  if (!box || ticks.length < 2) return null;
  const describe = (tick: Tick) => {
    const first = tick.entries[0]!;
    const lines = [first.sub, first.carried, tick.entries.length > 1 ? mergedWords(tick.entries.length) : null].filter((line): line is string => !!line);
    // One description, its lines as sentences: a line that ends without a stop gets one.
    return lines.map((line, i) => (i < lines.length - 1 && !/[.!?…”"]$/.test(line) ? `${line}.` : line)).join(' ');
  };
  const move = (to: number) => {
    const next = Math.max(0, Math.min(ticks.length - 1, to));
    setStop(next);
    navRef.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const from = focused ?? tabStop;
    const to = { ArrowDown: from + 1, ArrowRight: from + 1, ArrowUp: from - 1, ArrowLeft: from - 1, Home: 0, End: ticks.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      move(to);
    } else if (event.key === 'Escape' && shownTick) {
      event.preventDefault();
      event.stopPropagation();
      setPointer(null);
      setDismissed(true);
    }
  };
  const jump = (index: number) => {
    const id = ticks[index]?.entries[0]?.id;
    if (!id) return;
    setPointer(null);
    setStop(index);
    setJumped(id);
    onJump({ kind: 'message', messageId: id });
  };
  const first = shownTick?.entries[0] ?? null;
  return (
    <>
      <div
        ref={navRef}
        role="toolbar"
        aria-orientation="vertical"
        aria-label="Messages in this thread"
        className="ib-ticks"
        data-thread-ticks=""
        data-hot={active !== null ? '' : undefined}
        style={{ top: box.top + box.height / 2, right: box.right, width: box.pad - TEXT_GAP }}
        onPointerLeave={() => setPointer(null)}
        onKeyDown={onKeyDown}
      >
        {ticks.map((tick, index) => (
          <button
            key={tick.entries[0]!.id}
            type="button"
            tabIndex={index === tabStop ? 0 : -1}
            aria-label={tick.entries[0]!.title}
            aria-describedby={`${uid}-d${index}`}
            aria-current={index === current ? 'location' : undefined}
            data-current={index === current ? '' : undefined}
            data-shown={index === active ? '' : undefined}
            style={{ height: pitch, paddingRight: tickInset }}
            onPointerEnter={() => { setPointer(index); setDismissed(false); }}
            onFocus={() => { setFocused(index); setStop(index); setDismissed(false); }}
            onBlur={() => setFocused((was) => (was === index ? null : was))}
            onClick={() => jump(index)}
          >
            <i aria-hidden="true" style={{ width: tickLength(active === null ? null : Math.abs(index - active), longest) }} />
          </button>
        ))}
      </div>
      <div hidden>
        {ticks.map((tick, index) => (
          <span key={tick.entries[0]!.id} id={`${uid}-d${index}`}>{describe(tick)}</span>
        ))}
      </div>
      {shownTick && first && (
        <div ref={cardRef} className="ib-tickcard" aria-hidden="true" data-thread-tick-card="" style={{ right: box.right + tickInset + longest + CARD_GAP }}>
          <div className="ib-tickcard-t">{first.title}</div>
          {first.sub && <div className="ib-tickcard-s">{first.sub}</div>}
          {first.carried && <div className="ib-tickcard-c">{first.carried}</div>}
          {shownTick.entries.length > 1 && <div className="ib-tickcard-c">{mergedWords(shownTick.entries.length)}</div>}
        </div>
      )}
    </>
  );
}
