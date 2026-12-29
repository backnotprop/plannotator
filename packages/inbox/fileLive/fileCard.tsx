/** A file's card while it is being worked on: moving dots in its icon's box, who does it in the line under its name, and the whole card built anew from dots at each save. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { readInboxAttachmentKind, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { watchFile } from '../data/fileNews';
import { machineOf } from '../inboxUrl';
import { sizeCanvas } from './decode';
import { useDrawnPicture } from './drawnPicture';
import { dot, LATE_MS, moveDots, reduced, STEP_MS } from './dots';

const DOT_STEPS = 16;
const PITCH = 4.2;
/** The words are built over the first steps, then stand whole for the rest. */
const WORD_STEPS = 22;
const WORD_BUILT = 14;
const LETTER_PITCH = 3.1;
const FADE = { duration: 200, easing: 'ease-out', fill: 'forwards' } as const;
const BUILD = { duration: 600, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' } as const;

type Agent = { host: string; name: string };
interface State {
  file: { sha256: string; size: number; mtime: string } | null;
  agent: Agent | null;
  working: boolean;
  /** The agent only reads the file. */
  reads: boolean;
  /** The saves seen while the card was on screen: each one draws once. */
  saves: number;
}
export interface FileCard extends State {
  attachment: InboxAttachmentState;
  /** The element that must be on screen for the card to listen. */
  box: (el: HTMLElement | null) => void;
}

const REST: State = { file: null, agent: null, working: false, reads: false, saves: 0 };

/** `on`: this card shows the file as it is now (its newest one in the thread). `picture`: what it draws of a picture file. */
export function useFileCard(sent: InboxAttachmentState, on: boolean, picture?: (file: InboxAttachmentState) => string): FileCard {
  const [state, setState] = useState(REST);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const attachment = useMemo<InboxAttachmentState>(() => {
    const { file } = state;
    if (!file || sent.unavailable || (sent.current && sent.current.mtime >= file.mtime)) return sent;
    return { ...sent, current: { ...sent.current, ...file }, changed_since_sent: file.sha256 !== sent.sent_sha256 };
  }, [sent, state.file]);
  const shown = useRef('');
  shown.current = attachment.current?.sha256 ?? attachment.sent_sha256;
  const { id } = sent;

  useEffect(() => {
    if (!on || !el || typeof IntersectionObserver === 'undefined') return;
    let stop: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const rest = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      setState((was) => (was.working ? { ...was, working: false } : was));
    };
    const work = (agent: Agent | null, left: number, reads = false) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(rest, left + LATE_MS);
      setState((was) => (was.working && was.reads === reads && was.agent?.host === agent?.host && was.agent?.name === agent?.name ? was : { ...was, agent, reads, working: true }));
    };
    const listen = () =>
      watchFile(id, machineOf(id), (news) => {
        if (news.state === 'still') return rest();
        if (news.state === 'working') return work(news.agent ?? null, news.left, news.reads);
        if (news.left) work(news.agent ?? null, news.left, news.reads);
        else if (!news.first) rest();
        if (news.sha256 === shown.current) return;
        const { sha256, size, mtime } = news;
        shown.current = sha256;
        setState((was) => ({ ...was, file: { sha256, size, mtime }, saves: was.saves + (news.first ? 0 : 1) }));
      });
    const observer = new IntersectionObserver((entries) => {
      const seen = entries.at(-1)!.isIntersecting;
      if (seen && !stop) stop = listen();
      else if (!seen && stop) {
        stop();
        stop = null;
        rest();
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      stop?.();
      rest();
    };
  }, [on, el, id]);

  const drawn = useDrawnPicture(attachment, state.saves, picture && readInboxAttachmentKind(attachment.kind) === 'image' ? picture(attachment) : null);
  return { ...state, ...drawn, box: useCallback((next: HTMLElement | null) => setEl(next), []) };
}

/** One card of a list: `children` draws it with the file as it is now. */
export function FileCardLive({ sent, on, picture, children }: { sent: InboxAttachmentState; on: boolean; picture?: (file: InboxAttachmentState) => string; children: (card: FileCard) => ReactNode }) {
  return <>{children(useFileCard(sent, on, picture))}</>;
}

/** Pictures of the icon box's dots, one under the other. */
function drawDots(pen: CanvasRenderingContext2D, canvas: HTMLCanvasElement, size: number, height: number): void {
  const style = getComputedStyle(canvas);
  const [bright, quiet] = [style.color, style.outlineColor];
  const edge = (size - 6 * PITCH) / 2;
  for (let top = 0; top < height; top += size)
    for (let i = 0; i < 49; i += 1) {
      const lit = Math.random() < 0.38;
      pen.globalAlpha = lit ? [0.45, 0.75, 1][Math.floor(Math.random() * 3)]! : 0.16;
      pen.fillStyle = lit ? bright : quiet;
      pen.beginPath();
      dot(pen, edge + (i % 7) * PITCH, top + edge + Math.floor(i / 7) * PITCH, 1.24);
      pen.fill();
    }
}

/** The dots in an icon's box, over what it holds. */
export function CardDots({ card: { working } }: { card: FileCard }) {
  const root = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(working);
  if (working && !shown) setShown(true);

  useLayoutEffect(() => {
    const el = root.current;
    const canvas = el?.querySelector('canvas');
    if (!el || !canvas) return;
    const size = el.clientWidth;
    const moving = moveDots(canvas, { width: size, height: size, by: size, steps: DOT_STEPS }, (pen, height) => drawDots(pen, canvas, size, height));
    return () => moving?.cancel();
  }, [shown]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !shown) return;
    const fade = [
      el.animate([{ opacity: working ? 0 : 1 }, { opacity: working ? 1 : 0 }], FADE),
      ...[...el.parentElement!.children].filter((each) => each !== el && each.closest('.ib-fi')).map((each) => each.animate([{ opacity: working ? 1 : 0 }, { opacity: working ? 0 : 1 }], FADE)),
    ];
    if (!working) fade[0]!.onfinish = () => setShown(false);
    return () => {
      for (const each of fade) each.cancel();
    };
  }, [working, shown]);

  if (!shown) return null;
  return (
    <span ref={root} className="ib-card-dots" aria-hidden="true">
      <canvas />
    </span>
  );
}

/** Dots in the place of each letter not there yet, one picture a step, the first at the bottom (`moveDots`). `letters`: where each stands in the line. */
function drawLetters(pen: CanvasRenderingContext2D, color: string, height: number, letters: readonly { x: number; w: number }[], there: (step: number) => number): void {
  pen.fillStyle = color;
  pen.beginPath();
  for (let step = 0; step < WORD_BUILT; step += 1)
    for (const { x, w } of letters.slice(there(step))) {
      if (w === 0) continue;
      const cols = Math.max(1, Math.round(w / LETTER_PITCH));
      for (let i = 0; i < cols * 3; i += 1) {
        if (Math.random() < 0.45) continue;
        dot(pen, x + w / 2 + ((i % cols) - (cols - 1) / 2) * LETTER_PITCH, (WORD_STEPS - step + 0.5) * height + 0.5 + (Math.floor(i / cols) - 1) * LETTER_PITCH, 0.75);
      }
    }
  pen.fill();
}

/**
 * Inside the line under a file's name, over its own words while the file is worked on: who does it, or those words when
 * nobody is named, built from dots again and again. The text is laid out once and stands still: a window over it opens
 * letter by letter (it and the text move against each other), and the dots are a canvas of their own.
 */
export function CardWords({ card: { working, agent, reads }, own }: { card: FileCard; own: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const text = agent ? `${agent.name} · ${reads ? 'reading' : 'editing'}` : own;
  useLayoutEffect(() => {
    const el = root.current;
    const [open, canvas] = [el?.firstElementChild, el?.querySelector('canvas')];
    const words = open?.firstElementChild;
    if (!el || !open || !canvas || !(words?.firstChild instanceof Text) || reduced()) return;
    const box = el.getBoundingClientRect();
    const range = document.createRange();
    const all = [...text.matchAll(/./gsu)].map(({ 0: letter, index }) => {
      range.setStart(words.firstChild!, index);
      range.setEnd(words.firstChild!, index + letter.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.left - box.left, w: letter === ' ' || rect.right > box.right ? 0 : rect.width };
    });
    const there = (step: number) => Math.ceil((step / WORD_BUILT) * all.length);
    const whole = (px: number) => Math.round(px * devicePixelRatio) / devicePixelRatio;
    const height = Math.ceil(box.height * devicePixelRatio) / devicePixelRatio;
    const dots = moveDots(canvas, { width: box.width, height, by: height, steps: WORD_STEPS }, (pen) =>
      drawLetters(pen, getComputedStyle(canvas).color, height, all, there),
    );
    const width = whole(box.width);
    const steps = (way: 1 | -1) =>
      Array.from({ length: WORD_STEPS + 1 }, (_, step) => {
        const next = all[there(step)];
        return { transform: `translateX(${way * (step < WORD_BUILT && next ? whole(next.x) - width : 0)}px)`, easing: 'step-end' };
      });
    const timing = { duration: STEP_MS * WORD_STEPS, iterations: Infinity };
    const running = [dots, open.animate(steps(1), timing), words.animate(steps(-1), timing)];
    const now = document.timeline.currentTime;
    for (const each of running) if (each) each.startTime = now;
    return () => {
      for (const each of running) each?.cancel();
    };
  }, [working, text]);
  if (!working) return null;
  return (
    <span ref={root} className="ib-card-words" aria-hidden="true">
      <span>
        <span>{text}</span>
      </span>
      {!reduced() && <canvas />}
    </span>
  );
}

const BOX = '.ib-fi, .ib-art-stage';
const LINES = '.ib-nm, .ib-kd, .ib-ch, .ib-art-nm, .ib-art-kd, .ib-art-from';

/** The card in outline: dots around its icon's box and under each of its lines. */
function drawOutline(host: HTMLElement, canvas: HTMLCanvasElement): void {
  const frame = canvas.parentElement!.getBoundingClientRect();
  const pen = sizeCanvas(canvas, frame.width, frame.height);
  if (!pen) return;
  pen.fillStyle = getComputedStyle(canvas).color;
  const at = (x: number, y: number) => {
    pen.globalAlpha = 0.35 + 0.65 * Math.random();
    pen.fillRect(x - frame.left - 0.8, y - frame.top - 0.8, 1.6, 1.6);
  };
  const box = host.querySelector(BOX)?.getBoundingClientRect();
  if (box) {
    for (let x = box.left + 0.8; x <= box.right - 0.8; x += 3) at(x, box.top + 0.8), at(x, box.bottom - 0.8);
    for (let y = box.top + 0.8; y <= box.bottom - 0.8; y += 3) at(box.left + 0.8, y), at(box.right - 0.8, y);
  }
  for (const line of host.querySelectorAll<HTMLElement>(LINES)) {
    const range = document.createRange();
    range.selectNodeContents(line.querySelector('.ib-card-words > span > :last-child') ?? line);
    const own = line.getBoundingClientRect();
    const right = Math.min(range.getBoundingClientRect().right, own.right);
    for (let x = own.left + 1; x <= right; x += 3) at(x, own.bottom + 0.5);
  }
}

/** Last in a card: at each save the whole card goes to dots and is built back. */
export function CardBuild({ card: { saves } }: { card: FileCard }) {
  const layer = useRef<HTMLSpanElement>(null);
  const [built, setBuilt] = useState(saves);
  const running = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const el = layer.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const parts = ([...host.children] as HTMLElement[]).filter((each) => each !== el);
    // A save during the last one's build goes on from where the card is.
    const from = parts.map((part) => +getComputedStyle(part).opacity);
    const dots = +getComputedStyle(el).opacity;
    for (const each of running.current) each.cancel();
    const own = parts.map((part) => +getComputedStyle(part).opacity);
    if (reduced()) running.current = parts.map((part, i) => part.animate([{ opacity: 0.4 * own[i]! }, { opacity: own[i] }], { duration: 150, easing: 'ease-out' }));
    else {
      drawOutline(host, el.querySelector('canvas')!);
      const through = (first: number, low: number, last: number) => [{ opacity: first }, { opacity: low, offset: 0.3 }, { opacity: low, offset: 0.5 }, { opacity: last }];
      running.current = [el.animate(through(dots, 1, 0), BUILD), ...parts.map((part, i) => part.animate(through(from[i]!, 0.08 * own[i]!, own[i]!), BUILD))];
    }
    const [first] = running.current;
    if (first) first.onfinish = () => setBuilt(saves);
  }, [saves]);
  useEffect(() => () => running.current.forEach((each) => each.cancel()), []);
  if (saves === built) return null;
  return (
    <span ref={layer} className="ib-card-build" aria-hidden="true">
      <canvas />
    </span>
  );
}

/** Of each file, its newest card in the thread: the one that follows the file on disk. Older ones show what was sent. */
export function newestCards(attachments: readonly InboxAttachmentState[]): ReadonlySet<string> {
  return new Set(new Map(attachments.map((each) => [each.path, each.id])).values());
}
