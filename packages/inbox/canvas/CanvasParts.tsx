/**
 * A thread's canvas in the Inbox window: the thread header's canvas button
 * (only once the thread has a canvas; the reply box reaches it from its +
 * menu, compose/ReplyPlusMenu.tsx), the quiet mark that button carries (a
 * list row carries none), and the layer the editor is drawn in.
 *
 * The canvas takes the whole window, as Excalidraw does on its own site: its
 * tools across the top, its style panel at the left edge beside the drawing
 * rather than over a narrow pane's middle. The thread is one press away
 * (the layer's Thread button). The layer is a `<dialog open>`: every Inbox key
 * handler leaves a dialog's keys to it (shortcuts/guards.ts `modalOpen`), so a
 * letter pressed while drawing is Excalidraw's tool, never the thread's Reply.
 *
 * The editor itself is the lazy `#canvas-board` chunk; a person who never
 * opens a canvas loads none of it. This file's few styles are inline for that
 * reason too: the window's stylesheet does not grow.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CanvasBoardPart, PanePart } from '../lazyParts';
import { coverAgentMarks } from '../agents/motion';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import type { MachineView, OutboxView } from '../api';
import { canvasMarkOf, subscribeCanvasMarks, type CanvasMark, type CanvasReply } from './canvasApi';

const CanvasBoard = CanvasBoardPart.Part;

/** When the press that opens a canvas happened, for the time it takes to be ready (`canvas:ready`, CanvasBoard.tsx). */
function markOpen(): void {
  try {
    performance.clearMarks('canvas:open');
    performance.clearMeasures('canvas:ready');
    performance.mark('canvas:open');
  } catch {
    // No timing in this browser.
  }
}

/** A thread's canvas mark: nothing while it has no canvas (or an empty one). */
export function useCanvasMark(threadId: string | null): CanvasMark | undefined {
  return useSyncExternalStore(subscribeCanvasMarks, () => (threadId ? canvasMarkOf(threadId) : undefined));
}

const DOT: CSSProperties = { position: 'absolute', top: 5, right: 5, width: 6, height: 6, borderRadius: 3, pointerEvents: 'none' };

/** A press that opens a canvas: its timing starts, and the editor's chunk starts to arrive before the layer mounts. */
function startCanvasOpen(): void {
  markOpen();
  void CanvasBoardPart.preload().catch(() => {});
}

/**
 * The thread header's canvas button: opens and closes the thread's canvas. Only once the thread has a canvas (its
 * mark: something drawn on it, by the person or an agent), and while it is open; a thread without one has none.
 */
export function SketchButton({ threadId, open, onToggle, size = 16 }: { threadId: string; open: boolean; onToggle: () => void; size?: number }) {
  const mark = useCanvasMark(threadId);
  const press = () => {
    if (!open) startCanvasOpen();
    onToggle();
  };
  if (!mark && !open) return null;
  const tip = mark?.changed ? 'Canvas, changed by an agent' : 'Canvas';
  return (
    <Tip content={tip}>
      <button
        type="button"
        className={`ib-iconbtn${open ? ' ib-on' : ''}`}
        style={{ position: 'relative' }}
        aria-label={tip}
        aria-pressed={open}
        data-thread-sketch=""
        data-canvas-mark={mark ? (mark.changed ? 'changed' : 'has') : undefined}
        onClick={press}
      >
        <Icon name="diagram" size={size} />
        {mark && <span aria-hidden="true" style={{ ...DOT, background: mark.changed ? 'var(--primary)' : 'color-mix(in oklab, var(--muted-foreground) 55%, transparent)' }} />}
      </button>
    </Tip>
  );
}

const WINDOW: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 45,
  width: '100vw',
  height: '100dvh',
  maxWidth: 'none',
  maxHeight: 'none',
  margin: 0,
  padding: 0,
  border: 0,
  display: 'flex',
  flexDirection: 'column',
  background: 'var(--background)',
  color: 'var(--foreground)',
  overflow: 'hidden',
};
const HEAD: CSSProperties = { touchAction: 'none', flex: 'none', display: 'flex', alignItems: 'center', gap: 6, height: 52, padding: '0 10px 0 6px', boxShadow: '0 1px 0 color-mix(in oklab, var(--foreground) 9%, transparent)' };
const BACK: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, height: 44, minWidth: 44, padding: '0 10px 0 6px', border: 0, borderRadius: 9, background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14, fontWeight: 550, cursor: 'pointer', flex: 'none' };
const TITLE: CSSProperties = { flex: 1, minWidth: 0, margin: 0, fontSize: 14, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--muted-foreground)' };

/** A thread's title as the canvas's layer names it: one line, at most this long (the header cuts what does not fit and keeps the whole in its tip). */
export const CANVAS_TITLE_MAX = 120;
const titleShown = (subject: string) => {
  const line = Array.from(subject.replace(/\s+/g, ' ').trim());
  return line.length > CANVAS_TITLE_MAX ? `${line.slice(0, CANVAS_TITLE_MAX - 1).join('')}…` : line.join('');
};

/**
 * Focus as the canvas closes: back on what opened it, or, when that is gone (the + menu's row closes with its menu), on
 * the + or the canvas button of the pane the canvas belongs to, never another pane's.
 */
export function focusBack(opener: Element | null, threadId: string) {
  if (opener instanceof HTMLElement && opener.isConnected) return opener.focus({ preventScroll: true });
  const pane = document.querySelector(`.ib-pane[data-thread-id="${CSS.escape(threadId)}"]`);
  (pane?.querySelector<HTMLElement>('[data-reply-plus]') ?? pane?.querySelector<HTMLElement>('[data-thread-sketch]'))?.focus({ preventScroll: true });
}

/** The canvas, over the whole window. */
export function CanvasLayer({
  threadId,
  subject,
  dark,
  agent,
  agentMark,
  received,
  draft,
  onWords,
  onSend,
  onClose,
  outbox,
  machine,
  fromPlus = false,
}: {
  threadId: string;
  subject: string;
  dark: boolean;
  agent: string | null;
  /** That agent's icon, and whether the person's newest reply reached a running session of it. */
  agentMark?: ReactNode;
  received?: boolean;
  /** The reply box's words when the canvas opened: the bar starts from them. */
  draft: string;
  /** The bar's words as they change, so they go back to the reply box when the canvas closes. */
  onWords: (words: string) => void;
  onSend: (reply: CanvasReply) => void;
  onClose: () => void;
  /** The window's outbox, and the linked computer the thread lives on (null for this computer's): a save held for it ends there. */
  outbox: ReadonlyMap<string, OutboxView>;
  machine: MachineView | null;
  /** Opened from the reply box's +: on a canvas that holds something, a clear spot whose Send carries only the new drawing. */
  fromPlus?: boolean;
}) {
  // A chunk that could not arrive says so in the layer; the next open asks for it again.
  const failed = useCallback(() => CanvasBoardPart.retry(), []);
  const back = useRef<HTMLButtonElement | null>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    opener.current = document.activeElement;
    back.current?.focus({ preventScroll: true });
    // The Inbox behind the canvas takes no focus and no keys while the canvas is open: Tab stays in the layer.
    const behind = document.getElementById('root');
    const wasInert = behind?.hasAttribute('inert') ?? true;
    const alreadyCovered = behind?.hasAttribute('data-marks-covered');
    if (behind && !alreadyCovered) coverAgentMarks(behind, true);
    if (behind && !wasInert) behind.setAttribute('inert', '');
    return () => {
      if (behind && !alreadyCovered) coverAgentMarks(behind, false);
      if (behind && !wasInert) behind.removeAttribute('inert');
      focusBack(opener.current, threadId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per layer: its thread does not change while open
  }, []);
  return createPortal(
    <dialog open role="dialog" aria-modal="true" aria-label={`Canvas of ${titleShown(subject)}`} style={WINDOW} data-canvas-layer={threadId}>
      {/* The Inbox's own scope, so its icons and buttons look here as they do in the window (the layer sits on the page's body). */}
      <div className="pn-inbox" style={{ display: 'contents' }}>
      <header style={HEAD}>
        <button type="button" ref={back} style={BACK} onClick={onClose} data-canvas-back="" aria-label="Back to the thread">
          <Icon name="chevL" size={16} />
          Thread
        </button>
        <h2 style={TITLE} title={subject}>{titleShown(subject)}</h2>
        <Tip content="Close">
          <button type="button" className="ib-iconbtn" style={{ minWidth: 30, minHeight: 30, flex: 'none' }} aria-label="Close the canvas" onClick={onClose} data-canvas-close="">
            <Icon name="x" size={16} />
          </button>
        </Tip>
      </header>
      <PanePart loading={<div style={{ flex: 1 }} aria-busy="true" />} onFailed={failed}>
        <CanvasBoard threadId={threadId} dark={dark} agent={agent} agentMark={agentMark} received={received} draft={draft} onWords={onWords} onSend={onSend} outbox={outbox} machine={machine} fromPlus={fromPlus} />
      </PanePart>
      </div>
    </dialog>,
    document.body,
  );
}
