import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { Block } from '@plannotator/ui/types';
import { InboxApiError, type AttachmentView } from '../api';
import { attachmentBlocks } from '../attachments';
import { attachmentDrawReady } from '../threadDrawReady';
import { watchFile, type FileNews } from '../data/fileNews';
import { useInboxFileSource } from '../fileSource';
import { HostMark } from '../icons';
import { machineOf } from '../inboxUrl';
import { changedWords, pairsOf, sameAs } from './diff';
import { colorOf, decode, DECODE_MS, makeHighlight, rangesOf, textOf } from './decode';
import { dot, LATE_MS, moveDots, reduced } from './dots';
import { holdCodePlace } from './codePlace';
import { anchorOf, holdPlace, landedOn, snapshotOf, sourcesOf, type Snapshot } from './landing';
import { keptBlocks } from './keep';
import { articleOf, gutterOf, markBlocks, tickSections, type Marks, type MarksPlace } from './marks';

type Agent = { host: string; name: string };

/** The mark stands where the text changes, so it names only who changes it. */
const editorOf = (news: { agent?: Agent; reads?: boolean }) => (news.reads ? null : (news.agent ?? null));

/** The person is done once nothing held their place for this long. */
const DONE_MS = 400;
/** Late parts (coloured code, pictures) may move the page this long after newer text went in: the place is held. */
const HOLD_MS = 1_500;
/** The words an edit names stay marked until its save is on screen, and this long at most once nobody names them. */
const NAMED_MS = 3_000;
const DOT_STEPS = 24;
const GLIDE = { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' } as const;
const oldWords = makeHighlight('ib-live-old');

interface Options {
  attachment: InboxAttachmentState;
  view: AttachmentView | null;
  kind: string;
  /** The current text of a Markdown, text or code file is on screen. Code changes in place, with no marks. */
  on: boolean;
  blocks: readonly Block[];
  scroll: HTMLElement | null;
  area: RefObject<HTMLElement | null>;
  /** `kept`: its blocks, when it goes into the document as drawn. */
  show(view: AttachmentView, kept: Block[] | null): void;
  /** A read of newer text failed with this; null: the last one was answered. */
  failed(cause: unknown): void;
  announce(text: string): void;
  holding(): boolean;
}

/** A selection (the open toolbar holds it once the browser's own is gone), an open comment or a field being typed in, in this document: newer text waits for it. */
function heldBy(scroll: HTMLElement): boolean {
  const selection = getSelection();
  if (selection && !selection.isCollapsed && scroll.contains(selection.anchorNode)) return true;
  if (document.querySelector('[data-comment-popover], .annotation-toolbar') || scroll.querySelector('[data-popout]')) return true;
  const active = document.activeElement;
  return active instanceof HTMLElement && scroll.contains(active) && active.matches('input, textarea, [contenteditable="true"]');
}

/** The blocks `old` stands in, by the lines of the text on screen. */
function blocksOf(scroll: HTMLElement, blocks: readonly Block[], text: string, old: string): HTMLElement[] {
  const at = text.indexOf(old);
  if (at === -1) return [];
  const from = text.slice(0, at).split('\n').length;
  const to = from + old.trimEnd().split('\n').length - 1;
  return blocks.flatMap((block, i) => {
    const next = blocks[i + 1]?.startLine ?? Infinity;
    const el = block.startLine <= to && next > from ? scroll.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`) : null;
    return el ? [el] : [];
  });
}

const plain = (line: string) => line.replace(/^\s*(?:[-*+]|\d+\.|#+|>)\s+/u, '').replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/[*_`~]/gu, '').trim();

/**
 * An open document that an agent edits on disk: newer text goes in where it stands, its changed words as dots that
 * become letters, with the reader's place held. Before the save, the part an agent says it is editing is marked.
 */
export function useLiveFile({ attachment, view, kind, on, blocks, scroll, area, show, failed, announce, holding }: Options): { refresh(): void; layer: ReactNode } {
  const source = useInboxFileSource();
  const layerRef = useRef<HTMLDivElement>(null);
  const presenceRef = useRef<HTMLDivElement>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const now = useRef({ attachment, view, kind, blocks, scroll, show, failed, announce, holding, source });
  now.current = { attachment, view, kind, blocks, scroll, show, failed, announce, holding, source };
  const machine = machineOf(attachment.id);
  const live = useRef<{ news(news: FileNews): void; refresh(): void; landed(): void } | null>(null);

  useEffect(() => {
    if (!on || !scroll) return;
    let gone = false;
    let read: AbortController | null = null;
    /** The hash the file was last said to have; undefined: not said. */
    let wanted: string | undefined;
    let again = false;
    let next: { view: AttachmentView } | null = null;
    /** The file grew too large to show: the document goes once nothing holds it. */
    let refused: InboxApiError | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let freeSince = 0;
    let landedAt = -Infinity;
    let landing: { before: Snapshot; sha: string } | null = null;
    let marks: Marks | null = null;
    let waiting: Marks | null = null;
    let undoWords = () => {};
    let undoHold = () => {};
    // Being worked on: until when the Inbox says, and at which block.
    let work: { agent: Agent | null; over: ReturnType<typeof setTimeout> } | null = null;
    let at: HTMLElement | null = null;
    let named: string | undefined;
    let unname: ReturnType<typeof setTimeout> | null = null;
    let dots: { moving: Animation | null; rows: number } | null = null;
    let away = false;
    let untick = () => {};
    let pressed = false;

    const place = (): MarksPlace | null => (layerRef.current && area.current ? { scroll, layer: layerRef.current, area: area.current, blocks: now.current.blocks } : null);
    const shown = (block: HTMLElement) => {
      const view = scroll.getBoundingClientRect();
      const rect = block.getBoundingClientRect();
      return rect.bottom > view.top && rect.top < view.bottom;
    };

    // ── Where it is worked on: moving dots, and whose agent when known ──
    const drawDots = (root: HTMLElement, spot: MarksPlace, block: HTMLElement) => {
      const rows = Math.max(4, Math.min(36, Math.floor(block.getBoundingClientRect().height / 3)));
      if (dots?.rows === rows) return;
      dots?.moving?.cancel();
      const box = root.querySelector<HTMLElement>('.ib-live-dots')!;
      box.style.height = `${rows * 3}px`;
      const colors = [[colorOf(spot.layer, 'color-mix(in oklab, var(--foreground) 28%, transparent)'), 0.35, 0.72], [colorOf(spot.layer, 'var(--primary)'), 0.72, 1]] as const;
      const levels = Array.from({ length: DOT_STEPS * 2 }, () => Math.random());
      const moving = moveDots(box.querySelector('canvas')!, { width: 8, height: rows * 3, by: 3, steps: DOT_STEPS }, (pen, height) => {
        for (const [color, from, to] of colors) {
          pen.fillStyle = color;
          pen.beginPath();
          for (let i = 0; i < (height / 3) * 2; i += 1) {
            const level = levels[i % levels.length]!;
            if (level >= from && level < to) dot(pen, 2.5 + (i % 2) * 3, 1.5 + Math.floor(i / 2) * 3, 0.8);
          }
          pen.fill();
        }
      });
      dots = { moving, rows };
    };
    const tickWork = () => {
      untick();
      const spot = place();
      away = !!at && !shown(at);
      if (away) dots?.moving?.pause();
      else dots?.moving?.play();
      untick = spot && at && away ? tickSections(spot, [at], 'editing') : () => {};
    };
    const placeWork = () => {
      const root = presenceRef.current;
      const spot = place();
      if (!root || !spot) return;
      if (!work || !at?.isConnected) {
        at = null;
        delete root.dataset.on;
        dots?.moving?.cancel();
        dots = null;
        return tickWork();
      }
      const top = at.getBoundingClientRect().top - new DOMMatrixReadOnly(getComputedStyle(at).transform).m42 - spot.layer.getBoundingClientRect().top;
      root.style.transform = `translate(${gutterOf(spot) - 26}px, ${top + 2}px)`;
      root.dataset.on = '';
      drawDots(root, spot, at);
      tickWork();
    };
    const forget = () => {
      if (unname) clearTimeout(unname);
      unname = null;
      named = undefined;
      oldWords?.clear();
    };
    const endWork = () => {
      if (work) clearTimeout(work.over);
      work = null;
      forget();
      placeWork();
    };
    const onWork = (agent: Agent | null, left: number) => {
      if (work) clearTimeout(work.over);
      work = { agent, over: setTimeout(endWork, left + LATE_MS) };
      setAgent(agent);
    };
    const firstShown = () => {
      const top = scroll.getBoundingClientRect().top;
      return [...scroll.querySelectorAll<HTMLElement>('[data-block-id]')].find((el) => el.getBoundingClientRect().bottom > top + 60) ?? null;
    };
    /** The words the next edit takes out, marked where they stand. */
    const name = (old: string) => {
      const { view, blocks } = now.current;
      forget();
      const found = view ? blocksOf(scroll, blocks, view.text, old) : [];
      if (found.length === 0) return;
      named = old;
      at = found[0]!;
      const lines = old.split('\n').map(plain).filter(Boolean);
      for (const each of found) {
        const text = textOf(each);
        const spans = lines.flatMap((line) => {
          const start = text.indexOf(line);
          return start === -1 ? [] : [[start, start + line.length] as const];
        });
        for (const range of rangesOf(each, spans)) oldWords?.add(range);
      }
    };

    // ── Newer text ──
    const land = () => {
      if (!next || gone) return;
      const { view, blocks, show, kind, attachment } = now.current;
      waiting?.dispose();
      waiting = null;
      const unseen = marks?.unseen() ?? new Set();
      const given = next;
      next = null;
      landing = { before: snapshotOf(scroll, sourcesOf(blocks), unseen), sha: given.view.content_sha256 ?? '' };
      if (!view || landing.sha === view.content_sha256) return void (landing = null);
      undoWords();
      undoHold();
      marks?.dispose();
      marks = null;
      oldWords?.clear();
      // A comment's mark splits its block's words, so that block cannot take new ones.
      const kept = keptBlocks(blocks, attachmentBlocks(kind, given.view.text, attachment.name), (block) => !!scroll.querySelector(`[data-block-id="${CSS.escape(block.id)}"] :is(mark, [data-highlight-id], [data-bind-id])`));
      // Drawn and put in place in this one task: no frame shows the new text elsewhere.
      const hold = kind === 'code' ? holdCodePlace(scroll, view.text, given.view.text) : null;
      flushSync(() => show(given.view, kept));
      hold?.();
    };

    const landed = () => {
      const spot = place();
      if (!landing || !spot) return;
      const { before } = landing;
      landing = null;
      landedAt = performance.now();
      const calm = reduced();
      const after = landedOn(scroll, sourcesOf(spot.blocks), before);
      const anchor = anchorOf(before, after);
      if (anchor) holdPlace(scroll, anchor);

      const changed = after.blocks.flatMap((block, j) =>
        after.match[j] === -1 ? [{ block, spans: changedWords(before.blocks[after.pair[j]!]?.text, textOf(block)) }] : [],
      );
      // Blocks that stand elsewhere now glide there from where they were.
      const view = scroll.getBoundingClientRect();
      const moves: { block: HTMLElement; dy: number }[] = [];
      after.blocks.forEach((block, j) => {
        const was = before.blocks[after.pair[j]!];
        if (!was || calm) return;
        const rect = block.getBoundingClientRect();
        const dy = was.top - rect.top;
        if (Math.abs(dy) < 0.5 || Math.abs(dy) > view.height / 2 || rect.top > view.bottom || rect.bottom < view.top) return;
        moves.push({ block, dy });
      });
      const gliding = new Map(moves.map(({ block, dy }) => [block, { dy, animation: block.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], GLIDE) }]));
      undoWords = calm
        ? () => {}
        : decode(spot.layer, view, changed, (block) => {
            const moving = gliding.get(block);
            if (!moving || moving.animation.playState === 'finished') return null;
            return {
              dy: new DOMMatrixReadOnly(getComputedStyle(block).transform).m42,
              join: (el) => {
                const same = el.animate([{ transform: `translateY(${moving.dy}px)` }, { transform: 'none' }], GLIDE);
                same.startTime = moving.animation.startTime;
              },
            };
          });
      if (calm) for (const { block } of changed) block.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease' });

      const carried = after.blocks.filter((_, j) => after.match[j] !== -1 && before.blocks[after.match[j]!]!.unseen);
      const targets = [...changed.map((change) => change.block), ...carried];
      if (targets.length > 0) marks = markBlocks(spot, targets);
      resized.disconnect();
      resized.observe(articleOf(scroll));
      at = changed.at(-1)?.block ?? (at?.isConnected ? at : null);
      // An earlier save came in while the next edit was already named: that edit's words are still to change.
      if (named !== undefined && now.current.view?.text.includes(named)) {
        const ending = unname !== null;
        name(named);
        if (ending) unname = setTimeout(forget, NAMED_MS);
      } else forget();
      placeWork();

      if (anchor) {
        const article = scroll.querySelector('[data-doc-text-root]');
        const observer = new ResizeObserver(() => holdPlace(scroll, anchor));
        if (article) observer.observe(article);
        const stop = () => {
          observer.disconnect();
          clearTimeout(over);
          for (const type of MOVES) scroll.removeEventListener(type, stop);
          document.removeEventListener('keydown', stop, true);
        };
        const over = setTimeout(stop, HOLD_MS);
        for (const type of MOVES) scroll.addEventListener(type, stop, { passive: true });
        document.addEventListener('keydown', stop, true);
        undoHold = stop;
      }
    };

    const showWaiting = () => {
      const spot = place();
      if (!next || !spot) return;
      const begins = waiting === null;
      waiting?.dispose();
      const after = attachmentBlocks(now.current.kind, next.view.text, now.current.attachment.name);
      const [was, is] = [spot.blocks.map((b) => b.content), after.map((b) => b.content)];
      const match = sameAs(was, is);
      const pair = pairsOf(was, is, match);
      const targets = new Set<HTMLElement>();
      pair.forEach((old, j) => {
        if (match[j] !== -1) return;
        // New text with nothing in its place yet: beside the block it comes after.
        const block = spot.blocks[old !== -1 ? old! : (match.slice(0, j).findLast((i) => i !== -1) ?? 0)];
        const el = block && scroll.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(block.id)}"]`);
        if (el) targets.add(el);
      });
      waiting = markBlocks(spot, [...targets], { wait: true });
      if (begins) now.current.announce(`${now.current.attachment.name} has newer text. It goes in when you are done here.`);
    };

    const settle = () => {
      timer = null;
      if ((!next && !refused) || gone) return;
      const t = performance.now();
      const held = pressed || heldBy(scroll) || now.current.holding();
      if (held) {
        freeSince = 0;
        if (!waiting) showWaiting();
        timer = setTimeout(settle, 200);
        return;
      }
      if (waiting) {
        if (!freeSince) freeSince = t;
        if (t - freeSince < DONE_MS) return void (timer = setTimeout(settle, 100));
      }
      if (refused) return now.current.failed(refused);
      const early = landedAt + DECODE_MS - t;
      if (early > 0) return void (timer = setTimeout(settle, early));
      land();
    };

    // One read at a time: a save during one reads once more after it, so frequent saves on a slow line still land.
    const fetchNow = (sha: string | undefined) => {
      wanted = sha;
      if (read) return void (again = true);
      again = false;
      let got: string | undefined;
      const mine = (read = new AbortController());
      const { attachment, source, kind } = now.current;
      void source
        .view(attachment, 'current', mine.signal)
        .then(async (given) => {
          await attachmentDrawReady(kind as 'markdown', attachment.name, given);
          if (gone) return;
          got = given.content_sha256;
          refused = null;
          now.current.failed(null);
          if (given.content_sha256 === now.current.view?.content_sha256) {
            next = null;
            waiting?.dispose();
            waiting = null;
            return;
          }
          next = { view: given };
          if (waiting) showWaiting();
          if (!timer) settle();
        })
        .catch((cause) => {
          if (gone) return;
          if (!(cause instanceof InboxApiError && cause.code === 'attachment_too_large')) return now.current.failed(cause);
          refused = cause;
          next = null;
          waiting?.dispose();
          waiting = null;
          if (!timer) settle();
        })
        .finally(() => {
          read = null;
          if (!gone && again && (got === undefined || got !== wanted)) fetchNow(wanted);
        });
    };

    const onDown = () => void (pressed = true);
    const onUp = () => void (pressed = false);
    scroll.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    const onScroll = () => void (at && shown(at) === away && tickWork());
    const resized = new ResizeObserver(() => void (at && placeWork()));
    resized.observe(articleOf(scroll));
    scroll.addEventListener('scroll', onScroll, { passive: true });

    live.current = {
      refresh: () => fetchNow(now.current.attachment.current?.sha256),
      landed,
      news: (news) => {
        if (news.state === 'still') return endWork();
        if (news.state === 'working') {
          onWork(editorOf(news), news.left);
          if (news.old) name(news.old);
          else if (named !== undefined) unname ??= setTimeout(forget, NAMED_MS);
          at = at?.isConnected ? at : firstShown();
          return placeWork();
        }
        if (news.left) onWork(editorOf(news), news.left);
        else if (!news.first) endWork();
        if (news.sha256 !== now.current.view?.content_sha256 || next || refused) fetchNow(news.sha256);
      },
    };
    const unwatch = watchFile(attachment.id, machine, (news) => live.current?.news(news));
    return () => {
      gone = true;
      live.current = null;
      unwatch();
      read?.abort();
      if (timer) clearTimeout(timer);
      undoWords();
      undoHold();
      marks?.dispose();
      waiting?.dispose();
      resized.disconnect();
      endWork();
      scroll.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      scroll.removeEventListener('scroll', onScroll);
    };
  }, [on, scroll, attachment.id, machine, area]);

  useLayoutEffect(() => live.current?.landed(), [view]);

  return {
    refresh: useCallback(() => live.current?.refresh(), []),
    layer: (
      <div ref={layerRef} className="ib-live-layer" aria-hidden="true">
        <div ref={presenceRef} className="ib-live-presence">
          <span className="ib-live-dots"><canvas /></span>
          {agent && <span className="ib-live-agent"><HostMark host={agent.host} tip={false} /></span>}
        </div>
      </div>
    ),
  };
}

const MOVES = ['wheel', 'touchstart', 'pointerdown'] as const;
