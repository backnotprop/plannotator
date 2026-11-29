/**
 * The thread's tick rail: one short tick per entry (thread/tickEntries.ts) in the white band between the messages
 * and the thread pane's right edge, centred in it. The pointer on the rail (or focus on a tick) grows the ticks
 * inward toward the messages, the one under it longest, and shows ONE small card beside it for that entry. A click
 * (or Enter, Space) jumps to the message, unfolding it first (Thread's jumpTo). The tick in the accent colour is
 * where the person is: the last entry whose top passed the reading line, or the one they jumped to.
 *
 * Computers only: Thread mounts it with no file open beside or over the thread, not on a phone, not in Artifacts,
 * and it draws nothing for fewer than two entries. One Tab stop: plain Up and Down arrows move between the ticks
 * while one has focus (a group of buttons, not a shortcut); Escape hides the card.
 *
 * It lives INSIDE the thread's scroller, as its first child, pinned (`position: sticky`) to the scroller's top: the
 * wheel, a trackpad or a touch over a tick scrolls the thread like anywhere else, and the scroller's own scrollbar
 * draws over it. With a classic scrollbar the band is the padding left of the scrollbar's track, so the ticks never
 * sit on the track; an overlay scrollbar draws above them and keeps its grab. The ticks take only a narrow strip (STRIP)
 * at the band's OUTER edge: in the normal view that is the whole 30 px band; in a full-screen thread, whose band is
 * the wide margin, the rail sits at the window's edge as far from it as in the normal view, the card opens to its
 * left, and the margin between stays plain margin (no pointer, so no card and no jump there).
 * Sizes are read when the thread's box changes, never per message on a scroll: an IntersectionObserver says which
 * entries' tops passed the line, as the thread's seen-on-sight watch does.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { JumpTarget } from '../components/ReplacedQuestion';
import { atEnd } from '../seenOnSight';
import { drawnMessages } from '../thread/drawnMessages';
import { carriedWords, mergeTicks, mergedMark, mergedWords, railLayout, threadTickEntries, tickLength, TICK_REST, type Carried, type Tick, type TickMark } from '../thread/tickEntries';
import { Icon } from '../icons';

/**
 * The Inbox's own marks, as the list row's badges draw them (components/RowBadge.tsx: `questionBubble`, `todoOpen`)
 * and an action checklist's ticked box (`todo`), at the card text's size. The card is hidden from readers (the tick's
 * description says it in words); each mark still carries its words as a name.
 */
function MarkIcon({ mark, size }: { mark: TickMark; size: number }) {
  const name = mark.kind === 'question' ? 'questionBubble' : mark.state === 'done' ? 'todo' : 'todoOpen';
  return (
    <span className="ib-tickcard-m" role="img" aria-label={mark.kind === 'question' ? 'Question' : 'Action item'} data-mark={mark.kind} data-state={mark.state}>
      <Icon name={name} size={size} className={mark.kind === 'question' ? 'ib-qbub' : undefined} />
    </span>
  );
}

/** The last line: the counts as the row badges read them (mark, number), then the files, then a merged tick's "+N". */
function CarriedLine({ carried, merged }: { carried: Carried | null; merged: number }) {
  const files = carried?.files ?? [];
  return (
    <div className="ib-tickcard-c ib-tickcard-last" dir="auto">
      {carried && carried.questions > 0 && (
        <span className="ib-tickcard-n" role="img" aria-label={`${carried.questions} question${carried.questions === 1 ? '' : 's'}`}>
          <Icon name="questionBubble" size={12} className="ib-qbub" />{carried.questions}
        </span>
      )}
      {carried && carried.actions > 0 && (
        <span className="ib-tickcard-n" role="img" aria-label={`${carried.actions} action item${carried.actions === 1 ? '' : 's'}`}>
          <Icon name="todoOpen" size={12} />{carried.actions}
        </span>
      )}
      {files.length > 0 && <span className="ib-tickcard-f">{files.join(' · ')}</span>}
      {merged > 1 && <span className="ib-tickcard-more" aria-label={mergedWords(merged)}>{mergedMark(merged)}</span>}
    </div>
  );
}

/** The reading line, under the thread's top: an entry whose top passed it is where the person is. */
const READ_LINE = 80;
/** Kept clear above and below the ticks, and between a grown tick and the text. */
const RAIL_EDGE = 16;
const TEXT_GAP = 2;
/** The strip of the right band the ticks are centred in: the window's usual 30 px band, never more. */
const STRIP = 30;
/** How far a tick's hit area reaches past the tick's outer end. */
const HIT_PAST = 3;
/** The card's gap to the ticks, and to the top and bottom of the thread. */
const CARD_GAP = 8;

/** `shift`: how far the strip starts past the text's right edge (0 unless the band is wider than the strip). */
interface Box { height: number; padTop: number; strip: number; shift: number }
const NONE: ReadonlySet<string> = new Set();

function measure(body: HTMLElement): Box | null {
  if (body.clientHeight <= 0) return null;
  const style = getComputedStyle(body);
  const band = parseFloat(style.paddingRight) || 0;
  const strip = Math.min(STRIP, band);
  return { height: body.clientHeight, padTop: parseFloat(style.paddingTop) || 0, strip, shift: band - strip };
}

export function ThreadTickRail({ messages, bodyRef, onJump, launchOn = false, hidden }: {
  messages: readonly InboxMessageWire[];
  bodyRef: RefObject<HTMLDivElement | null>;
  onJump: (target: JumpTarget) => void;
  /** Thread's rules for what it draws (thread/drawnMessages.ts): permission prompts' cards with launching on, */
  launchOn?: boolean;
  /** and what the Reviews view leaves out. */
  hidden?: ReadonlySet<string>;
}) {
  const entries = useMemo(() => threadTickEntries(messages, drawnMessages(messages, { launchOn, hidden: hidden ?? NONE })), [messages, launchOn, hidden]);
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
      return was && now && was.height === now.height && was.padTop === now.padTop && was.strip === now.strip && was.shift === now.shift ? was : now;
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

  // Each entry's tick (merged ticks hold several), read in one pass.
  const tickOf = useMemo(() => {
    const map = new Map<string, number>();
    ticks.forEach((tick, index) => { for (const e of tick.entries) map.set(e.id, index); });
    return map;
  }, [ticks]);
  const active = pointer ?? (dismissed ? null : focused);
  const shownTick = active === null ? null : (ticks[active] ?? null);
  const at = (id: string | null) => (id === null ? -1 : (tickOf.get(id) ?? -1));
  const current = at(jumped ?? spied);
  const tabStop = Math.min(stop ?? Math.max(0, current), ticks.length - 1);
  const railHeight = ticks.length * pitch;
  // In the strip (its left edge `shift` past the text): the tick's outer end at the strip's middle plus half a resting
  // tick, and grown inward up to TEXT_GAP from the strip's left edge.
  const tickEnd = box ? box.strip / 2 + TICK_REST / 2 : TICK_REST;
  const longest = Math.max(TICK_REST, tickEnd - TEXT_GAP);

  // The card beside its tick, shifted to stay inside the thread's view (measured once per tick shown).
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !box || active === null) return;
    const centre = box.height / 2 - railHeight / 2 + (active + 0.5) * pitch;
    const top = Math.min(Math.max(centre - card.offsetHeight / 2, CARD_GAP), box.height - CARD_GAP - card.offsetHeight);
    card.style.top = `${Math.max(CARD_GAP, top)}px`;
  }, [active, box, pitch, railHeight]);

  // Keyboard focus on a tick stays with its entry when the ticks merge differently (an arrival, the view's height):
  // onto the tick that holds that entry now, or the nearest one when it went. Only while focus was on the rail.
  const held = useRef<{ id: string; index: number; el: HTMLButtonElement } | null>(null);
  useLayoutEffect(() => {
    const was = held.current;
    const nav = navRef.current;
    if (!was || !nav) return;
    const active = document.activeElement;
    const lost = !was.el.isConnected && (active === null || active === document.body);
    if (!lost && !nav.contains(active)) return;
    const want = tickOf.get(was.id) ?? Math.min(ticks.length - 1, Math.floor((was.index * ticks.length) / Math.max(1, entries.length)));
    const button = nav.querySelectorAll<HTMLButtonElement>(':scope > button')[want];
    if (button && button !== active) button.focus({ preventScroll: true });
  }, [ticks, tickOf, entries.length]);

  if (!box || ticks.length < 2) return null;
  const describe = (tick: Tick) => {
    const first = tick.entries[0]!;
    // In full words: the mark's state, the muted words, what the message carried, how many more the tick stands for.
    const said = first.said && first.sub && !first.said.toLowerCase().endsWith(first.sub.toLowerCase()) ? `${first.said}. ${first.sub}` : (first.said ?? first.sub);
    const lines = [said, first.carried ? carriedWords(first.carried) : null, tick.entries.length > 1 ? mergedWords(tick.entries.length) : null].filter((line): line is string => !!line);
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
    // Plain Up and Down only: with Alt, Ctrl, Cmd or Shift held the key is the browser's or another control's.
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    const to = !plain ? undefined : event.key === 'ArrowDown' ? from + 1 : event.key === 'ArrowUp' ? from - 1 : undefined;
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
  const focusOn = (index: number, el: HTMLButtonElement) => {
    const id = ticks[index]!.entries[0]!.id;
    held.current = { id, index: entries.findIndex((e) => e.id === id), el };
    setFocused(index);
    setStop(index);
    setDismissed(false);
  };
  const blurFrom = (index: number, event: React.FocusEvent<HTMLButtonElement>) => {
    setFocused((was) => (was === index ? null : was));
    const to = event.relatedTarget as Node | null;
    if (to && navRef.current?.contains(to)) return;
    if (to) { held.current = null; return; }
    // Focus went nowhere: the person clicked away, or a re-merge took this tick out (then the effect above moves it on).
    const el = event.currentTarget;
    requestAnimationFrame(() => { if (held.current?.el === el && el.isConnected && !navRef.current?.contains(document.activeElement)) held.current = null; });
  };
  return (
    // Pinned to the scroller's top over its top padding (the margin takes the height back; a sticky box sticks at the
    // padding's inner edge, so `top` reaches back over it), so the rail's middle is the view's middle at every scroll;
    // it draws nothing itself and takes no pointer.
    <div className="ib-ticks-pin" data-thread-ticks-pin="" style={{ top: -box.padTop, height: box.padTop, marginTop: -box.padTop }}>
      <div
        ref={navRef}
        role="toolbar"
        aria-orientation="vertical"
        aria-label="Messages in this thread"
        className="ib-ticks"
        data-thread-ticks=""
        data-hot={active !== null ? '' : undefined}
        style={{ top: box.height / 2, left: `calc(100% + ${box.shift + TEXT_GAP}px)`, width: tickEnd + HIT_PAST - TEXT_GAP }}
        onPointerLeave={() => setPointer(null)}
        onKeyDown={onKeyDown}
      >
        {ticks.map((tick, index) => (
          <button
            key={index}
            type="button"
            tabIndex={index === tabStop ? 0 : -1}
            aria-label={tick.entries[0]!.title}
            aria-describedby={`${uid}-d${index}`}
            aria-current={index === current ? 'location' : undefined}
            data-current={index === current ? '' : undefined}
            data-shown={index === active ? '' : undefined}
            style={{ height: pitch, paddingRight: HIT_PAST }}
            onPointerEnter={() => { setPointer(index); setDismissed(false); }}
            onFocus={(event) => focusOn(index, event.currentTarget)}
            onBlur={(event) => blurFrom(index, event)}
            onClick={() => jump(index)}
          >
            <i aria-hidden="true" style={{ width: tickLength(active === null ? null : Math.abs(index - active), longest) }} />
          </button>
        ))}
      </div>
      <div hidden>
        {ticks.map((tick, index) => (
          <span key={index} id={`${uid}-d${index}`}>{describe(tick)}</span>
        ))}
      </div>
      {shownTick && first && (
        <div ref={cardRef} className="ib-tickcard" aria-hidden="true" data-thread-tick-card="" style={{ right: CARD_GAP - TEXT_GAP - box.shift }}>
          <div className="ib-tickcard-t" dir="auto">{first.mark && <MarkIcon mark={first.mark} size={13} />}{first.title}</div>
          {first.sub && <div className="ib-tickcard-s" dir="auto">{first.sub}</div>}
          {(first.carried || shownTick.entries.length > 1) && <CarriedLine carried={first.carried} merged={shownTick.entries.length} />}
        </div>
      )}
    </div>
  );
}
