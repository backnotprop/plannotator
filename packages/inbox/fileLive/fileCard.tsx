/** A file's card while an agent works on it: its icon's box fills with dots, and a save builds the icon back and decodes the changed line. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { watchFile } from '../data/runSteps';
import { HostMark } from '../icons';
import { machineOf } from '../inboxUrl';
import { decode, sizeCanvas } from './decode';
import type { Span } from './diff';

/** An agent that is done keeps the card's dots until its save, this long at most. */
const CLAIM_MS = 3_000;
/** The Inbox ends a quiet edit after 20 s; with the line down its word never comes. */
const LOST_MS = 30_000;
const STEP_MS = 140;
const BUILD = { duration: 600, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' } as const;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

type Agent = { host: string; name: string };
interface State {
  file: { sha256: string; size: number; mtime: string } | null;
  agent: Agent | null;
  editing: boolean;
  /** The saves seen while the card was on screen: each one draws once. */
  saves: number;
}
export interface FileCard extends State {
  attachment: InboxAttachmentState;
  /** The element that must be on screen for the card to listen. */
  box: (el: HTMLElement | null) => void;
}

const REST: State = { file: null, agent: null, editing: false, saves: 0 };

/** `on`: this card shows the file as it is now (its newest one in the thread). */
export function useFileCard(sent: InboxAttachmentState, on: boolean): FileCard {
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
    let landed = false;
    const rest = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      setState((was) => (was.editing ? { ...was, editing: false } : was));
    };
    const restIn = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(rest, ms);
    };
    const listen = () =>
      watchFile(id, machineOf(id), (news) => {
        if (news.state === 'editing') {
          landed = false;
          restIn(LOST_MS);
          setState((was) => ({ ...was, agent: news.agent, editing: true }));
        } else if (news.state === 'still') {
          if (landed) rest();
          else restIn(CLAIM_MS);
        } else if (news.sha256 !== shown.current) {
          const { sha256, size, mtime } = news;
          shown.current = sha256;
          landed = true;
          if (timer) clearTimeout(timer);
          timer = null;
          setState((was) => ({ file: { sha256, size, mtime }, agent: news.agent ?? was.agent, editing: false, saves: was.saves + (news.first ? 0 : 1) }));
        }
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

  return { ...state, attachment, box: useCallback((next: HTMLElement | null) => setEl(next), []) };
}

/** One card of a list: `children` draws it with the file as it is now. */
export function FileCardLive({ sent, on, children }: { sent: InboxAttachmentState; on: boolean; children: (card: FileCard) => ReactNode }) {
  return <>{children(useFileCard(sent, on))}</>;
}

const iconOf = (dots: HTMLElement) => [...dots.parentElement!.children].filter((each) => each !== dots);

function paintDots(canvas: HTMLCanvasElement, size: number, marked: boolean): void {
  const pen = sizeCanvas(canvas, size, size);
  if (!pen) return;
  const style = getComputedStyle(canvas);
  const pitch = (size - 5) / 6;
  for (let i = 0; i < 49; i += 1) {
    const [x, y] = [i % 7, Math.floor(i / 7)];
    // The middle is the mark's.
    if (marked && x > 1 && x < 5 && y > 1 && y < 5) continue;
    const lit = Math.random() < (marked ? 0.34 : 0.6);
    pen.globalAlpha = lit ? 0.4 + Math.random() * 0.6 : 0.22;
    pen.fillStyle = lit ? style.color : style.outlineColor;
    pen.beginPath();
    pen.arc(2.5 + x * pitch, 2.5 + y * pitch, 0.95, 0, Math.PI * 2);
    pen.fill();
  }
}

/** The dots in an icon's box, over its icon (`.ib-fi`), and the icon built back at a save. `icon`: the box holds the file's icon. */
export function CardDots({ card, icon = true }: { card: FileCard; icon?: boolean }) {
  const { editing, agent, saves } = card;
  const root = useRef<HTMLSpanElement>(null);
  const drawn = useRef(saves);
  const [building, setBuilding] = useState(false);
  const wasEditing = useRef(false);
  if (saves !== drawn.current && !building) setBuilding(true);

  useLayoutEffect(() => {
    const canvas = root.current?.querySelector('canvas');
    if (!canvas || !editing) return;
    wasEditing.current = true;
    const size = root.current!.clientWidth;
    const paint = () => paintDots(canvas, size, true);
    paint();
    const own = icon ? iconOf(root.current!) : [];
    const away = own.map((each) => each.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' }));
    const timer = reduced() ? undefined : setInterval(paint, STEP_MS);
    return () => {
      clearInterval(timer);
      for (const each of away) each.cancel();
      for (const each of own) each.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    };
  }, [editing, icon]);

  useLayoutEffect(() => {
    if (saves === drawn.current) return;
    drawn.current = saves;
    const el = root.current;
    const canvas = el?.querySelector('canvas');
    const from = wasEditing.current ? 1 : 0;
    wasEditing.current = false;
    const end = () => setBuilding(false);
    if (!el || !canvas || (!icon && !from)) return end();
    const own = icon ? iconOf(el) : [];
    if (reduced()) {
      for (const each of own) each.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
      return end();
    }
    paintDots(canvas, el.clientWidth, false);
    const all = [
      canvas.animate([{ opacity: from }, { opacity: 1, offset: 0.3 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], BUILD),
      ...own.map((each) => each.animate([{ opacity: 1 - from }, { opacity: 0.06, offset: 0.3 }, { opacity: 0.06, offset: 0.5 }, { opacity: 1 }], BUILD)),
    ];
    all[0]!.onfinish = end;
    return () => {
      for (const each of all) each.cancel();
    };
  }, [saves, icon]);

  if (!editing && !building) return null;
  return (
    <span ref={root} className="ib-card-dots" data-editing={editing ? '' : undefined} aria-hidden="true">
      <canvas />
      {editing && agent && <HostMark host={agent.host} tip={false} />}
    </span>
  );
}

/** Beside a card's changed line: at each save its letters are dots first. `line` finds it from the layer's parent. */
export function CardLine({ card, line }: { card: FileCard; line: string }) {
  const { saves } = card;
  const layer = useRef<HTMLSpanElement>(null);
  const drawn = useRef(saves);
  useLayoutEffect(() => {
    if (saves === drawn.current) return;
    drawn.current = saves;
    const block = layer.current?.parentElement?.querySelector<HTMLElement>(line);
    if (!layer.current || !block) return;
    if (reduced()) return void block.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
    const spans: Span[] = [...(block.textContent ?? '').matchAll(/\S{1,2}/gu)].map((part) => [part.index, part.index + part[0].length]);
    return decode(layer.current, new DOMRect(0, 0, innerWidth, innerHeight), [{ block, spans }], () => null);
  }, [saves, line]);
  return <span ref={layer} className="ib-card-line" aria-hidden="true" />;
}

/** Of each file, its newest card in the thread: the one that follows the file on disk. Older ones show what was sent. */
export function newestCards(attachments: readonly InboxAttachmentState[]): ReadonlySet<string> {
  return new Set(new Map(attachments.map((each) => [each.path, each.id])).values());
}
