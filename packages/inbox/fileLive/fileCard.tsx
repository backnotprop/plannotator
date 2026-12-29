/** A file's card while it is being worked on: its icon's box is moving dots, each save decodes the changed line, and at the end the dots build the icon back. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { watchFile } from '../data/runSteps';
import { HostMark } from '../icons';
import { machineOf } from '../inboxUrl';
import { decode } from './decode';
import { dot, LATE_MS, moveDots, reduced } from './dots';
import type { Span } from './diff';

const DOT_STEPS = 16;
const BUILD = { duration: 600, easing: 'cubic-bezier(0.77, 0, 0.175, 1)' } as const;

type Agent = { host: string; name: string };
interface State {
  file: { sha256: string; size: number; mtime: string } | null;
  agent: Agent | null;
  working: boolean;
  /** The saves seen while the card was on screen: each one draws once. */
  saves: number;
}
export interface FileCard extends State {
  attachment: InboxAttachmentState;
  /** The element that must be on screen for the card to listen. */
  box: (el: HTMLElement | null) => void;
}

const REST: State = { file: null, agent: null, working: false, saves: 0 };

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
    const rest = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      setState((was) => (was.working ? { ...was, working: false } : was));
    };
    const work = (agent: Agent | null, left: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(rest, left + LATE_MS);
      setState((was) => (was.working && was.agent?.host === agent?.host && was.agent?.name === agent?.name ? was : { ...was, agent, working: true }));
    };
    const listen = () =>
      watchFile(id, machineOf(id), (news) => {
        if (news.state === 'still') return rest();
        if (news.state === 'working') return work(news.agent ?? null, news.left);
        if (news.left) work(news.agent ?? null, news.left);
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

  return { ...state, attachment, box: useCallback((next: HTMLElement | null) => setEl(next), []) };
}

/** One card of a list: `children` draws it with the file as it is now. */
export function FileCardLive({ sent, on, children }: { sent: InboxAttachmentState; on: boolean; children: (card: FileCard) => ReactNode }) {
  return <>{children(useFileCard(sent, on))}</>;
}

const iconOf = (dots: HTMLElement) => [...dots.parentElement!.children].filter((each) => each !== dots);

/** Pictures of dots, one under the other. `marked`: the middle is the agent's mark's. */
function drawDots(pen: CanvasRenderingContext2D, canvas: HTMLCanvasElement, size: number, height: number, marked: boolean): void {
  const style = getComputedStyle(canvas);
  const [bright, quiet] = [style.color, style.outlineColor];
  const pitch = (size - 5) / 6;
  for (let top = 0; top < height; top += size)
    for (let i = 0; i < 49; i += 1) {
      const [x, y] = [i % 7, Math.floor(i / 7)];
      if (marked && x > 1 && x < 5 && y > 1 && y < 5) continue;
      const lit = Math.random() < (marked ? 0.34 : 0.6);
      pen.globalAlpha = lit ? 0.4 + Math.random() * 0.6 : 0.22;
      pen.fillStyle = lit ? bright : quiet;
      pen.beginPath();
      dot(pen, 2.5 + x * pitch, top + 2.5 + y * pitch, 0.95);
      pen.fill();
    }
}

/** The dots in an icon's box, over its icon (`.ib-fi`), and the icon built back at the end. `icon`: the box holds the file's icon. */
export function CardDots({ card, icon = true }: { card: FileCard; icon?: boolean }) {
  const { working, agent, saves } = card;
  const root = useRef<HTMLSpanElement>(null);
  const was = useRef({ working, saves });
  const [building, setBuilding] = useState(false);
  // The end of the work, or a save nobody works on: the icon is built back.
  if (!building && !working && (was.current.working || saves !== was.current.saves)) setBuilding(true);
  const marked = agent !== null;

  useLayoutEffect(() => {
    const canvas = root.current?.querySelector('canvas');
    if (!canvas || !working) return;
    const size = root.current!.clientWidth;
    const moving = moveDots(canvas, { width: size, height: size, by: size, steps: DOT_STEPS }, (pen, height) => drawDots(pen, canvas, size, height, marked));
    const away = icon ? iconOf(root.current!).map((each) => each.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' })) : [];
    return () => {
      moving?.cancel();
      for (const each of away) each.cancel();
    };
  }, [working, marked, icon]);

  useLayoutEffect(() => {
    const from = was.current.working ? 1 : 0;
    was.current = { working, saves };
    if (!building) return;
    const el = root.current;
    const canvas = el?.querySelector('canvas');
    const end = () => setBuilding(false);
    if (working || !el || !canvas || (!icon && !from)) return end();
    const own = icon ? iconOf(el) : [];
    if (reduced()) {
      for (const each of own) each.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
      return end();
    }
    const size = el.clientWidth;
    moveDots(canvas, { width: size, height: size, by: 0, steps: 1 }, (pen) => drawDots(pen, canvas, size, size, false))?.cancel();
    const all = [
      canvas.animate([{ opacity: from }, { opacity: 1, offset: 0.3 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], BUILD),
      ...own.map((each) => each.animate([{ opacity: 1 - from }, { opacity: 0.06, offset: 0.3 }, { opacity: 0.06, offset: 0.5 }, { opacity: 1 }], BUILD)),
    ];
    all[0]!.onfinish = end;
    return () => {
      for (const each of all) each.cancel();
    };
  }, [building, working, saves, icon]);

  if (!working && !building) return null;
  return (
    <span ref={root} className="ib-card-dots" data-working={working ? '' : undefined} aria-hidden="true">
      <canvas />
      {working && agent && <HostMark host={agent.host} tip={false} />}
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
