import { useEffect, useId, useLayoutEffect, useRef, type ClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { arrowLeavesFilter, panelMove, type PanelColumn, type PanelCursor } from './panelKeys';

/**
 * The panel frame of New message (approval `.product/approved/new-message-launcher-v3/`, V3 · Panel): a chip on the To
 * line turns the dialog body into a picker in place, the where panel (projects) or the who panel (agents). One frame
 * for both: a filter across the top, its columns side by side (a computer rail on the left when another computer is
 * linked, the main list, a column on the right), an optional foot. One Escape closes it and focus goes back to the
 * control that opened it (the caller's `onClose`); the keys are panelKeys.ts's walk, no new key. ⌘↵ (Ctrl+Enter) in a
 * panel is its Enter, never compose's Send: the message is hidden and To is being changed.
 *
 * The dialog hides its body while a panel is open (`data-panel` on the dialog, composePanel.css), so the words, files
 * and thread name stay as they were and come back as they were.
 */
export interface PanelApi {
  /** The id of a row's element (`aria-activedescendant`), by its column and key. */
  idOf: (col: string, key: string) => string;
  /** The id of a column's listbox. */
  listId: (col: string) => string;
  cursor: PanelCursor;
  /** The pointer over a row moves the keys' highlight there, as the menus did. */
  hover: (col: string, key: string) => void;
}

/**
 * A press outside the panel closes it; a press on the control that opened it (`opener`) is that control's own. Nothing
 * drawn under `ref` (the where panel's folder browser while it is not open): no press closes anything.
 */
export function usePressOutside(ref: RefObject<HTMLElement | null>, opener: string, onClose: () => void): void {
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target && ref.current && !ref.current.contains(target) && !target.closest(opener)) onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [ref, onClose, opener]);
}

export function ComposePanel({
  kind,
  placeholder,
  query,
  onQuery,
  onPaste,
  columns,
  cursor,
  onCursor,
  onEnter,
  onClose,
  opener,
  head,
  foot,
  phone = false,
  attrs,
  children,
}: {
  kind: 'where' | 'who';
  placeholder: string;
  query: string;
  onQuery: (query: string) => void;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
  columns: readonly PanelColumn[];
  cursor: PanelCursor;
  onCursor: (cursor: PanelCursor) => void;
  onEnter: (cursor: PanelCursor) => void;
  onClose: () => void;
  /** The control that opened the panel: a press on it toggles the panel, so it is not a press outside. */
  opener: string;
  /** A phone sheet's bar (Back and its title), above the filter. */
  head?: ReactNode;
  /** Under the columns, on one row; drawn with the panel's ids when its items are rows the keys walk. */
  foot?: ReactNode | ((api: PanelApi) => ReactNode);
  phone?: boolean;
  attrs?: Record<string, string | undefined>;
  children: (api: PanelApi) => ReactNode;
}) {
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const colIndex = (col: string) => Math.max(0, columns.findIndex((c) => c.id === col));
  const idOf = (col: string, key: string) => {
    const column = columns[colIndex(col)];
    return `ib-pnl-${uid}-${colIndex(col)}-${column ? column.keys.indexOf(key) : -1}`;
  };
  const listId = (col: string) => `ib-pnl-${uid}-list-${colIndex(col)}`;
  const active = cursor.key !== null && columns.some((c) => c.id === cursor.col && c.keys.includes(cursor.key!)) ? idOf(cursor.col, cursor.key) : undefined;

  useEffect(() => {
    inputRef.current?.focus();
    // A pick sends the keys to the message while the panel still hides it, so that focus is lost to the page: once
    // the panel is gone (the message shows again), put it there.
    const host = ref.current?.closest('dialog');
    return () => {
      if (host?.isConnected && host.open && (!document.activeElement || document.activeElement === document.body)) host.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    };
  }, []);
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  usePressOutside(ref, opener, onClose);
  const api: PanelApi = { idOf, listId, cursor, hover: (col, key) => (cursor.col !== col || cursor.key !== key) && onCursor({ col, key }) };

  const onKey = (event: ReactKeyboardEvent) => {
    if (holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'Escape') {
      // One Escape: the panel only (compose's own Escape would close the dialog).
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    // ⌘↵ on a control inside the panel (the folder browser's) is never compose's Send.
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.target !== inputRef.current) {
      event.preventDefault();
      return;
    }
    // A button inside the panel (a machine's Copy) takes its own keys.
    if (event.target !== inputRef.current) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      onCursor(panelMove(columns, cursor, event.key));
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey) {
      if (!arrowLeavesFilter(event.key, inputRef.current!)) return;
      const next = panelMove(columns, cursor, event.key);
      if (next.col === cursor.col) return;
      event.preventDefault();
      onCursor(next);
      return;
    }
    // Enter, and ⌘↵ as Enter: the highlighted row (none: nothing). Its default prevented, so the dialog never sends.
    if (event.key === 'Enter') {
      event.preventDefault();
      onEnter(cursor);
    }
  };

  return (
    <div ref={ref} className="ib-pnl" data-compose-panel={kind} data-phone={phone ? '' : undefined} onKeyDown={onKey} {...attrs}>
      {head}
      <div className="ib-cp-filter ib-pnl-filter">
        <Icon name="search" size={14} />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId(cursor.col)}
          aria-activedescendant={active}
          aria-label={placeholder}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onPaste={onPaste}
        />
      </div>
      <div className="ib-pnl-cols">{children(api)}</div>
      {foot && <div className="ib-pnl-foot">{typeof foot === 'function' ? foot(api) : foot}</div>}
    </div>
  );
}

/**
 * One row of a panel: the where panel's project row, which the who panel's rows share (48 px, an 18 px mark, two lines:
 * a name and, muted under it, where or how it is; something quiet at the right; the check slot at the end). The keys'
 * highlight is a fill; the row To names now carries the check. `titleTip`: the whole title in the app's tooltip while
 * the title is cut.
 */
export function PanelRow({
  id,
  on,
  current,
  disabled,
  mark,
  title,
  titleTip,
  sub,
  end,
  label,
  description,
  attrs,
  onHover,
  onPick,
  className,
}: {
  id: string;
  on: boolean;
  current?: boolean;
  disabled?: boolean;
  mark: ReactNode;
  title: ReactNode;
  titleTip?: string;
  sub?: ReactNode;
  end?: ReactNode;
  label: string;
  description?: string;
  attrs?: Record<string, string | undefined>;
  onHover: () => void;
  onPick: () => void;
  className?: string;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={!disabled && on}
      aria-disabled={disabled ? 'true' : undefined}
      aria-label={label}
      aria-description={description}
      className={`ib-pnl-row${on && !disabled ? ' ib-hl' : ''}${className ? ` ${className}` : ''}`}
      data-current={current ? '' : undefined}
      onPointerMove={() => !disabled && !on && onHover()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => !disabled && onPick()}
      {...attrs}
    >
      <span className="ib-pnl-mark" aria-hidden="true">
        {mark}
      </span>
      <span className="ib-pnl-text">
        {titleTip ? (
          <Tip content={titleTip} cut>
            <span className="ib-pnl-title" dir="auto">
              {title}
            </span>
          </Tip>
        ) : (
          <span className="ib-pnl-title" dir="auto">
            {title}
          </span>
        )}
        {sub && (
          <span className="ib-pnl-sub" dir="auto">
            {sub}
          </span>
        )}
      </span>
      {end && <span className="ib-pnl-end">{end}</span>}
      <span className="ib-cp-check" aria-hidden="true">
        {current && <Icon name="check" size={15} />}
      </span>
    </div>
  );
}

/**
 * A column's caption (the who panel's "Running sessions", a Herdr column's "Herdr space"): slim, muted, sentence case.
 * `wrap`: it takes a second line rather than cut a word (the who panel's "New session in <project> on <computer>").
 */
export function PanelCaption({ children, wrap = false }: { children: ReactNode; wrap?: boolean }) {
  return (
    <div className={wrap ? 'ib-pnl-cap ib-pnl-capwrap' : 'ib-pnl-cap'} aria-hidden="true">
      {children}
    </div>
  );
}
