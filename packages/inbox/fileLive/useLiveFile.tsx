import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { Block } from '@plannotator/ui/types';
import type { AttachmentView } from '../api';
import { attachmentBlocks } from '../attachments';
import { attachmentDrawReady } from '../threadDrawReady';
import { watchFile, type FileNews } from '../data/runSteps';
import { useInboxFileSource } from '../fileSource';
import { HostMark } from '../icons';
import { machineOf } from '../inboxUrl';
import { changedWords, pairsOf, sameAs } from './diff';
import { colorOf, decode, DECODE_MS, makeHighlight, rangesOf, sizeCanvas, textOf } from './decode';
import { anchorOf, holdPlace, landedOn, snapshotOf, sourcesOf, type Snapshot } from './landing';
import { keptBlocks } from './keep';
import { gutterOf, markBlocks, tickSections, type Marks, type MarksPlace } from './marks';

type Agent = { host: string; name: string };

/** The person is done once nothing held their place for this long. */
const DONE_MS = 400;
/** Late parts (coloured code, pictures) may move the page this long after newer text went in: the place is held. */
const HOLD_MS = 1_500;
/** An edit whose agent is done keeps its mark until its save is on screen, and this long at most when none comes. */
const CLAIM_MS = 3_000;
const GLIDE = { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' } as const;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const oldWords = makeHighlight('ib-live-old');

interface Options {
  attachment: InboxAttachmentState;
  view: AttachmentView | null;
  kind: string;
  /** The current text of a Markdown or text file is on screen. */
  on: boolean;
  blocks: readonly Block[];
  scroll: HTMLElement | null;
  area: RefObject<HTMLElement | null>;
  /** `kept`: its blocks, when it goes into the document as drawn. */
  show(view: AttachmentView, kept: Block[] | null): void;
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
export function useLiveFile({ attachment, view, kind, on, blocks, scroll, area, show, announce, holding }: Options): { refresh(): void; layer: ReactNode } {
  const source = useInboxFileSource();
  const layerRef = useRef<HTMLDivElement>(null);
  const presenceRef = useRef<HTMLDivElement>(null);
  const [agent, setAgent] = useState<Agent | null>(null);
  const now = useRef({ attachment, view, kind, blocks, scroll, show, announce, holding, source });
  now.current = { attachment, view, kind, blocks, scroll, show, announce, holding, source };
  const machine = machineOf(attachment.id);
  const live = useRef<{ news(news: FileNews): void; refresh(): void; landed(): void } | null>(null);

  useEffect(() => {
    if (!on || !scroll) return;
    let gone = false;
    let read: AbortController | null = null;
    let next: { view: AttachmentView; agent: Agent | null } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let freeSince = 0;
    let landedAt = 0;
    let landing: { before: Snapshot; sha: string; agent: Agent | null } | null = null;
    let marks: Marks | null = null;
    let waiting: Marks | null = null;
    let undoWords = () => {};
    let undoHold = () => {};
    // An agent at work: where, and whether it is still editing.
    let at: { block: HTMLElement; agent: Agent } | null = null;
    let editing = false;
    let claim: { agent: Agent; old?: string; ending: ReturnType<typeof setTimeout> | null; landed: boolean } | null = null;
    let dots: ReturnType<typeof setInterval> | null = null;
    let untick = () => {};
    let pressed = false;

    const place = (): MarksPlace | null => (layerRef.current && area.current ? { scroll, layer: layerRef.current, area: area.current, blocks: now.current.blocks } : null);
    const shown = (block: HTMLElement) => {
      const view = scroll.getBoundingClientRect();
      const rect = block.getBoundingClientRect();
      return rect.bottom > view.top && rect.top < view.bottom;
    };

    // ── The agent's mark and its moving dots ──
    const stopDots = () => {
      if (dots) clearInterval(dots);
      dots = null;
    };
    const drawPresence = () => {
      const root = presenceRef.current;
      const spot = place();
      if (!root || !spot || !at?.block.isConnected) return;
      const canvas = root.querySelector('canvas')!;
      const rect = at.block.getBoundingClientRect();
      const rows = Math.max(4, Math.min(36, Math.floor(rect.height / 3)));
      const pen = sizeCanvas(canvas, 8, rows * 3);
      const quiet = colorOf(spot.layer, 'color-mix(in oklab, var(--foreground) 28%, transparent)');
      const bright = colorOf(spot.layer, 'var(--primary)');
      let state = Array.from({ length: rows * 2 }, () => Math.random());
      const paint = () => {
        if (!pen || !at || !shown(at.block)) return;
        state = [Math.random(), Math.random(), ...state.slice(0, -2)];
        pen.clearRect(0, 0, 8, rows * 3);
        for (const [color, from, to] of [[quiet, 0.35, 0.72], [bright, 0.72, 1]] as const) {
          pen.fillStyle = color;
          pen.beginPath();
          state.forEach((level, i) => {
            if (level < from || level >= to) return;
            const [x, y] = [2.5 + (i % 2) * 3, 1.5 + Math.floor(i / 2) * 3];
            pen.moveTo(x + 0.8, y);
            pen.arc(x, y, 0.8, 0, Math.PI * 2);
          });
          pen.fill();
        }
      };
      stopDots();
      paint();
      if (editing && !reduced()) dots = setInterval(paint, 140);
    };
    const placePresence = () => {
      const root = presenceRef.current;
      const spot = place();
      if (!root || !spot) return;
      if (!at) {
        delete root.dataset.on;
        stopDots();
        return;
      }
      const top = at.block.getBoundingClientRect().top - new DOMMatrixReadOnly(getComputedStyle(at.block).transform).m42 - spot.layer.getBoundingClientRect().top;
      root.style.transform = `translate(${gutterOf(spot) - 26}px, ${top + 2}px)`;
      root.dataset.on = '';
      root.toggleAttribute('data-editing', editing);
      drawPresence();
    };
    const leave = () => {
      at = null;
      placePresence();
    };
    const tickEditing = () => {
      untick();
      const spot = place();
      untick = spot && editing && at && !shown(at.block) ? tickSections(spot, [at.block], 'editing') : () => {};
    };
    const endEditing = () => {
      if (claim?.ending) clearTimeout(claim.ending);
      claim = null;
      editing = false;
      oldWords?.clear();
      tickEditing();
    };

    const onEditing = (who: Agent, old: string | undefined) => {
      const { view, blocks } = now.current;
      if (!view) return;
      if (claim?.ending) clearTimeout(claim.ending);
      claim = { agent: who, ...(old ? { old } : {}), ending: null, landed: false };
      oldWords?.clear();
      const found = old ? blocksOf(scroll, blocks, view.text, old) : [];
      const top = scroll.getBoundingClientRect().top;
      const block = found[0] ?? (at?.block.isConnected ? at.block : [...scroll.querySelectorAll<HTMLElement>('[data-block-id]')].find((el) => el.getBoundingClientRect().bottom > top + 60));
      if (!block) return;
      editing = true;
      at = { block, agent: who };
      setAgent(who);
      placePresence();
      tickEditing();
      const lines = (old ?? '').split('\n').map(plain).filter(Boolean);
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
      landing = { before: snapshotOf(scroll, sourcesOf(blocks), unseen), sha: given.view.content_sha256 ?? '', agent: given.agent };
      if (!view || landing.sha === view.content_sha256) return void (landing = null);
      undoWords();
      undoHold();
      marks?.dispose();
      marks = null;
      oldWords?.clear();
      // A comment's mark splits its block's words, so that block cannot take new ones.
      const kept = keptBlocks(blocks, attachmentBlocks(kind, given.view.text, attachment.name), (block) => !!scroll.querySelector(`[data-block-id="${CSS.escape(block.id)}"] :is(mark, [data-highlight-id], [data-bind-id])`));
      // Drawn and put in place in this one task: no frame shows the new text elsewhere.
      flushSync(() => show(given.view, kept));
    };

    const landed = () => {
      const spot = place();
      if (!landing || !spot) return;
      const { before, agent: who } = landing;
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
      // The mark goes to the newest edit; a save nobody claimed shows none.
      const last = changed.at(-1)?.block;
      if (who && last) {
        at = { block: last, agent: who };
        setAgent(who);
      } else at = null;
      if (targets.length > 0)
        marks = markBlocks(spot, targets, {
          onRead: (block) => {
            if (!editing && at?.block === block) leave();
          },
        });
      if (claim?.ending) endEditing();
      else if (claim) {
        // An earlier save came in while the next edit was already named: that edit's words are still to change.
        if (claim.old !== undefined && now.current.view?.text.includes(claim.old)) onEditing(claim.agent, claim.old);
        else claim.landed = true;
      }
      placePresence();
      tickEditing();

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
      now.current.announce(`${now.current.attachment.name} has newer text. It goes in when you are done here.`);
    };

    const settle = () => {
      timer = null;
      if (!next || gone) return;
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
      const early = landedAt + DECODE_MS - t;
      if (early > 0) return void (timer = setTimeout(settle, early));
      land();
    };

    const fetchNow = (who: Agent | null) => {
      read?.abort();
      const mine = (read = new AbortController());
      const { attachment, source, kind } = now.current;
      void source
        .view(attachment, 'current', mine.signal)
        .then(async (given) => {
          await attachmentDrawReady(kind as 'markdown', attachment.name, given);
          if (mine.signal.aborted || gone) return;
          if (given.content_sha256 === now.current.view?.content_sha256) {
            next = null;
            waiting?.dispose();
            waiting = null;
            return;
          }
          const again = waiting !== null;
          next = { view: given, agent: who ?? next?.agent ?? null };
          if (again) showWaiting();
          if (!timer) settle();
        })
        .catch(() => {});
    };

    const onDown = () => void (pressed = true);
    const onUp = () => void (pressed = false);
    scroll.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    const onScroll = () => editing && tickEditing();
    scroll.addEventListener('scroll', onScroll, { passive: true });

    live.current = {
      refresh: () => fetchNow(null),
      landed,
      news: (news) => {
        if (news.state === 'editing') onEditing(news.agent, news.old);
        else if (news.state === 'still') {
          if (!claim || claim.ending) return;
          const over = () => {
            endEditing();
            if (marks === null) leave();
            else placePresence();
          };
          if (claim.landed) over();
          else claim.ending = setTimeout(over, CLAIM_MS);
        } else if (news.sha256 !== now.current.view?.content_sha256 || next) fetchNow(news.agent ?? null);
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
      endEditing();
      leave();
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
          <canvas />
          {agent && <span className="ib-live-agent"><HostMark host={agent.host} tip={false} /></span>}
        </div>
      </div>
    ),
  };
}

const MOVES = ['wheel', 'touchstart', 'pointerdown'] as const;
