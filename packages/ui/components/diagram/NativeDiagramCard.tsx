import { placeNativeNote } from './nativeNotePlacement';
import { ArrowUp, Code2, ExternalLink, Link2, MessageCircle, Paperclip, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DiagramPart, DiagramReference } from '@plannotator/diagrams';
import type { ScreenRect } from '../../utils/diagram-projection';
import { refCardTarget, loadRefCard, peekRefCard } from '../../utils/refCard';
import { RefCardView } from '../RefHoverCard';
import { SparklesIcon } from '../SparklesIcon';
import { Button } from '../ui/button';
import type { NativeDiagramFileReference } from './nativeDiagramDrawing';

export type SubmitResult = boolean | void | Promise<boolean | void>;

function LinkDetail({ reference, showTitle }: { reference: Extract<DiagramReference, { kind: 'link' }>; showTitle: boolean }) {
  const { url, title } = reference;
  const target = useMemo(() => refCardTarget(url), [url]);
  const [result, setResult] = useState(() => target ? peekRefCard(target) : null);
  useEffect(() => {
    if (!target) return;
    let active = true;
    void loadRefCard(url, target).then(answer => { if (active) setResult(answer); });
    return () => { active = false; };
  }, [target, url]);
  if (target && result?.ok) return <RefCardView href={url} target={target} result={result} />;
  return <>
    {showTitle && <strong className="ndr-reference-title"><Link2 size={15} />{title}</strong>}
    <a className="ndr-link" href={url} target="_blank" rel="noopener noreferrer">{url}<ExternalLink size={13} /></a>
  </>;
}

export function ReferenceDetails({ part, onOpenFile, pin, index, setIndex }: {
  part: DiagramPart;
  onOpenFile?: (ref: NativeDiagramFileReference) => void;
  pin: () => void;
  index: number;
  setIndex: (index: number) => void;
}) {
  const reference = part.refs[index] ?? part.refs[0];
  if (!reference) return null;
  return <div className="ndr-references">
    {part.refs.length > 1 && <ul aria-label="References">{part.refs.map((ref, i) => <li key={i}>
      <button type="button" aria-current={i === index || undefined} onClick={() => { pin(); setIndex(i); }}>
        {ref.kind === 'file' ? <Code2 size={15} /> : <Link2 size={15} />}<span>{ref.title}</span>
      </button>
    </li>)}</ul>}
    {reference.kind === 'link' ? <LinkDetail key={reference.url} reference={reference} showTitle={part.refs.length === 1} /> : <>
      {part.refs.length === 1 && <strong className="ndr-reference-title"><Code2 size={15} />{reference.title}</strong>}
      <div className="ndr-file-path">{reference.path}</div>
      <div className="ndr-file-actions">
        {reference.start !== undefined && <span>{reference.end !== undefined && reference.end !== reference.start ? `Lines ${reference.start}–${reference.end}` : `Line ${reference.start}`}</span>}
        {reference.url ? <a className="ndr-link" href={reference.url} target="_blank" rel="noopener noreferrer">Open file <ExternalLink size={13} /></a>
          : onOpenFile && <Button size="xs" variant="secondary" onClick={() => onOpenFile(reference)}>Open file</Button>}
      </div>
    </>}
  </div>;
}

/** Which side of its part a card stands on; `offset`: where the person dragged it, kept from the part's corner. */
export type CardSide = 'right' | 'left' | 'below' | 'above' | 'offset';

/**
 * Where a part's card stands for its part on screen (`anchor`): beside it, on the right if there is room, else on the
 * left; else below it, else above; or at `offset` from its corner once dragged. Then held inside the frame (`room`).
 * With `side` (a moving camera: the side the card had when the move began), that side is kept, and the card is never
 * pushed onto its part to stay in the frame: it goes out of the frame with its part instead.
 */
export function cardSpot(anchor: ScreenRect, size: { width: number; height: number }, room: { width: number; height: number },
  offset: { x: number; y: number } | null, side?: CardSide): { left: number; top: number; side: CardSide } {
  const gap = 8;
  const { width, height } = size;
  const right = anchor.left + anchor.width + gap, left = anchor.left - width - gap;
  const below = anchor.top + anchor.height + gap, above = anchor.top - height - gap;
  const chosen: CardSide = side ?? (offset ? 'offset' : right + width <= room.width - gap ? 'right' : left >= gap ? 'left'
    : below + height <= room.height - gap ? 'below' : 'above');
  const by = offset ?? { x: 0, y: 0 };
  const x = chosen === 'offset' ? anchor.left + by.x : chosen === 'right' ? right : chosen === 'left' ? left : anchor.left;
  const y = chosen === 'offset' ? anchor.top + by.y : chosen === 'below' ? below : chosen === 'above' ? above : anchor.top;
  const kept = side !== undefined;
  const lowX = kept && chosen === 'left' ? -Infinity : gap, highX = kept && chosen === 'right' ? Infinity : room.width - width - gap;
  const lowY = kept && chosen === 'above' ? -Infinity : gap, highY = kept && chosen === 'below' ? Infinity : room.height - height - gap;
  return { left: Math.max(lowX, Math.min(highX, x)), top: Math.max(lowY, Math.min(highY, y)), side: chosen };
}

/** Places a part's card for its part on screen now, keeping the side it has (`cardSpot`); null for a note on a pin. */
export type CardPlacer = (anchor: ScreenRect) => { left: number; top: number };

/** Keep the card beside its part as the drawing moves. Its header can also be dragged clear of the drawing. */
export function FloatingCard({ anchor, part, others, onPan, heading, children, mode, host, pinned, pinBounds, onClose, onEnter, onLeave, keyboardOpen, compact, placer }: {
  anchor: ScreenRect;
  /** Given, while the card is open: how to place it for where its part is now, as it is placed at rest (`cardSpot`). */
  placer?: { current: CardPlacer | null };
  /** With `pinBounds`: the part the note is about, which the note opens beside and never covers. */
  part?: ScreenRect;
  /** With `pinBounds`: the other parts' words, which the note keeps clear of where it can. */
  others?: readonly ScreenRect[];
  /**
   * With `pinBounds`: moves the drawing by `dy` px, so a part a phone's note would cover shows above it. What it returns
   * runs when the note closes (to move the drawing back).
   */
  onPan?: (dy: number) => (() => boolean) | void;
  heading: string;
  children: ReactNode;
  mode: 'references' | 'write' | 'note';
  host: HTMLElement | null;
  pinned: boolean;
  pinBounds?: readonly ScreenRect[];
  onClose: () => void;
  onEnter: () => void;
  onLeave: () => void;
  keyboardOpen: boolean;
  /** A small popover (`NativeDiagramReview`'s `compactCard`). */
  compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState({ width: 0, height: 0, roomWidth: 0, roomHeight: 0, controls: [] as ScreenRect[] });
  const [offset, setOffset] = useState<{ x: number; y: number } | null>(null);
  // Replacing the references with a narrower editor keeps the card at the same place.
  const previous = useRef<{ mode: typeof mode; left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const last = previous.current;
    if (!pinBounds && mode === 'write' && last && last.mode !== 'write') {
      setOffset({ x: last.left - anchor.left, y: last.top - anchor.top });
    }
    previous.current = { mode, left: box.offsetLeft, top: box.offsetTop };
  });
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !host) return;
    const controls = [...host.querySelectorAll('[data-diagram-zoom-strip], [data-native-ask], [data-native-latest]')];
    const measure = () => {
      const room = host.getBoundingClientRect();
      setGeometry({ width: node.offsetWidth, height: node.offsetHeight, roomWidth: host.clientWidth, roomHeight: host.clientHeight,
        controls: controls.map(control => { const box = control.getBoundingClientRect(); return { left: box.left - room.left, top: box.top - room.top, width: box.width, height: box.height }; }) });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(host);
    for (const control of controls) observer.observe(control);
    return () => observer.disconnect();
  }, [host, mode]);
  useEffect(() => {
    if (keyboardOpen && mode !== 'write') ref.current?.focus({ preventScroll: true });
  }, [keyboardOpen, mode]);

  const { width, height, roomWidth, roomHeight } = geometry;
  const size = { width, height }, room = { width: roomWidth, height: roomHeight };
  const spot = cardSpot(anchor, size, room, offset);
  const note = !offset && pinBounds ? placeNativeNote(anchor, part ?? anchor, width, height, roomWidth, roomHeight, pinBounds, geometry.controls, others) : null;
  useLayoutEffect(() => {
    if (placer) placer.current = note ? null : (at: ScreenRect) => cardSpot(at, size, room, offset, spot.side);
  });
  useLayoutEffect(() => () => { if (placer) placer.current = null; }, [placer]);
  // Once the note has its size, move the drawing so its part shows beside the note. If the note then grows (its words
  // laid out), the move is redone as one, unless something else has moved the drawing since. Closing the note moves it
  // back.
  const moved = useRef({ by: 0, times: 0 });
  const unpan = useRef<(() => boolean) | undefined>(undefined);
  const pan = width > 0 && roomWidth > 0 ? note?.pan ?? 0 : 0;
  useLayoutEffect(() => {
    if (Math.abs(pan) < 1 || !onPan || moved.current.times >= 3) return;
    if (unpan.current && !unpan.current()) { moved.current.times = 3; unpan.current = undefined; return; }
    moved.current = { by: moved.current.by + pan, times: moved.current.times + 1 };
    const undo = onPan(moved.current.by);
    unpan.current = typeof undo === 'function' ? undo : undefined;
  }, [pan, onPan]);
  useEffect(() => () => { unpan.current?.(); unpan.current = undefined; moved.current = { by: 0, times: 0 }; }, []);
  return <div ref={ref} role="dialog" aria-label={heading} tabIndex={-1} data-diagram-control="" className="ndr-card"
    data-mode={mode} data-positioned-note={pinBounds ? '' : undefined} data-pinned={pinned || undefined} data-compact={compact || undefined}
    style={note ? { left: note.left, top: note.top } : { left: spot.left, top: spot.top }}
    onWheelCapture={e => e.stopPropagation()} onPointerEnter={onEnter} onPointerLeave={onLeave}
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}
    onPointerDown={e => {
      if (!pinned || !e.isPrimary || !(e.target instanceof Element) || !e.target.closest('.ndr-card-head') || e.target.closest('button,a')) return;
      if (roomWidth <= 640) return;
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: e.currentTarget.offsetLeft, top: e.currentTarget.offsetTop };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (!start || e.pointerId !== start.id) return;
      setOffset({ x: start.left + e.clientX - start.x - anchor.left, y: start.top + e.clientY - start.y - anchor.top });
    }}
    onLostPointerCapture={() => { drag.current = null; }}>
    {children}
  </div>;
}

/** A button of a part's card: its icon and words, or with `iconOnly` its icon, named by its words. */
export interface CardAction { label: string; icon: ReactNode; iconOnly?: boolean; run: () => void }

export function CardActionButton({ action }: { action: CardAction }) {
  return action.iconOnly
    ? <Button type="button" size="icon" variant="ghost" className="ndr-icon-action" aria-label={action.label} title={action.label} onClick={action.run}>{action.icon}</Button>
    : <Button type="button" size="xs" variant="ghost" onClick={action.run}>{action.icon}{action.label}</Button>;
}

export function RefActions({ onComment, onAsk, actions = [] }: { onComment?: () => void; onAsk?: () => void; actions?: readonly CardAction[] }) {
  if (!onComment && !onAsk && !actions.length) return null;
  return <div className="ndr-actions">
    {onComment && <Button size="xs" variant="ghost" onClick={onComment}><MessageCircle />Comment</Button>}
    {actions.map(action => <CardActionButton key={action.label} action={action} />)}
    {onAsk && <Button size="xs" variant="ghost" onClick={onAsk}><SparklesIcon />Ask AI</Button>}
  </div>;
}

export function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button className="ndr-close" size="icon" variant="ghost" aria-label={label} onClick={onClick}><X size={15} /></Button>;
}

export function SavedNote({ number, text, onEdit, onDelete, onDeleted, onClose }: {
  number: number; text: string; onEdit?: () => void; onDelete?: () => SubmitResult; onDeleted: () => void; onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function remove() {
    if (pending || !onDelete) return;
    setPending(true);
    try {
      if (await onDelete() === false) setFailed(true);
      else onDeleted();
    } catch { setFailed(true); }
    finally { setPending(false); }
  }
  return <div className="ndr-saved" aria-busy={pending}>
    <div className="ndr-note-heading">Comment {number}
      {onEdit && <button type="button" disabled={pending} onClick={onEdit}>Edit</button>}
      {onDelete && <button type="button" disabled={pending} onClick={() => void remove()}>Delete</button>}
    </div>
    <p>{text}</p>{failed && <div className="ndr-error" role="alert">Couldn’t delete this comment. Try again.</div>}
    <CloseButton label="Close comment" onClick={onClose} />
  </div>;
}

export function TextEditor({ initial, label, ask, original, lead, onSubmit, onDone, onCancel, onChange }: {
  initial: string; label: string; ask?: 'side' | 'thread'; original?: string;
  /** At the start of the editor's one row of buttons (the part's other actions, as icons). */
  lead?: ReactNode;
  onSubmit: (body: string) => SubmitResult; onDone: (body: string) => void; onCancel: () => void; onChange?: (body: string) => void;
}) {
  const [text, setText] = useState(initial);
  const [error, setError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    input.current?.focus({ preventScroll: true });
    return () => { mounted.current = false; };
  }, []);
  async function submit() {
    const body = text.trim();
    if (!body || pending.current || error?.unavailable) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      if (await onSubmit(body) === false) throw new Error();
      if (mounted.current) onDone(body);
    } catch (cause) {
      if (mounted.current) {
        const unavailable = !ask && cause instanceof DOMException && cause.name === 'NotSupportedError';
        const message = unavailable ? cause.message : ask ? 'Couldn’t send the question. Try again.' : 'Couldn’t save the comment. Try again.';
        setError({ message, unavailable });
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return <div className="ndr-editor" data-ask-destination={ask} aria-busy={busy}>
    <textarea ref={input} rows={2} aria-label={label} value={text} readOnly={busy}
      placeholder={ask ? 'Ask a question…' : 'Add a comment…'} onChange={e => { setText(e.target.value); onChange?.(e.target.value); }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === 'Enter' && (ask ? !e.shiftKey : e.ctrlKey || e.metaKey)) { e.preventDefault(); void submit(); }
      }} />
    {error && <div className="ndr-error" role="alert">{error.message}</div>}
    <div className="ndr-editor-actions">
      {lead && <span className="ndr-editor-lead">{lead}</span>}
      {!ask && <Button size="xs" variant="ghost" onClick={onCancel} type="button">Cancel</Button>}
      <Button size={ask === 'side' ? 'icon' : 'xs'} disabled={busy || error?.unavailable || !text.trim() || (text.trim() === original)} type="button" onClick={() => void submit()} aria-label={ask === 'side' ? 'Send question' : undefined}>
        {ask === 'thread' ? 'Send question to thread' : ask === 'side' ? <ArrowUp /> : original !== undefined ? 'Save' : 'Add comment'}
      </Button>
    </div>
  </div>;
}

export function AskDrawer({ title, part, onClose, children }: { title: string; part?: DiagramPart; onClose: () => void; children: ReactNode }) {
  return <aside className="ndr-ask" data-diagram-control="" role="dialog" aria-label="Ask AI" onWheelCapture={e => e.stopPropagation()}
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
    <header><strong>Ask AI</strong><CloseButton label="Close Ask AI" onClick={onClose} /></header>
    <div className="ndr-ask-context">{part ? <Paperclip size={15} /> : <MessageCircle size={15} />}{part?.title ?? title}</div>
    {children}
  </aside>;
}
