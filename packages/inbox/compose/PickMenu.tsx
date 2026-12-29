import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon, type IconName } from '../icons';

export interface MenuItem {
  key: string;
  title: string;
  quiet?: string | null;
  cap?: string;
  /** It can't be picked: its title says why. */
  off?: true;
}

/**
 * The Inbox's picker look (`.ib-cp-picker`, as New review's pull request menu), for a branch or a repository: a filter, a list, a check on the pick.
 * `within`: the button and the menu; a press outside it closes the menu. `onClose(true)`: focus goes back to the button.
 */
export function PickMenu({ className, icon, items, selected, phone, title, find = 'Find a branch', within, onPick, onClose }: { className: string; icon?: IconName; find?: string; items: readonly MenuItem[]; selected: string; phone: boolean; title: string; within: RefObject<HTMLElement | null>; onPick: (key: string) => void; onClose: (focusBack: boolean) => void }) {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase();
  const shown = useMemo(() => items.filter((item) => !words || `${item.title} ${item.quiet ?? ''}`.toLowerCase().includes(words)), [items, words]);
  const [hl, setHl] = useState(() => Math.max(0, items.findIndex((item) => item.key === selected)));
  const at = Math.min(hl, shown.length - 1);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const optionId = (i: number) => `ib-cp-wl-${uid}-${i}`;
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  // The pick as it opens and the row the keys reach stay in view; the pointer's never scrolls.
  const byKey = useRef(true);
  useLayoutEffect(() => {
    if (byKey.current) document.getElementById(optionId(at))?.scrollIntoView?.({ block: 'nearest' });
    byKey.current = false;
  });
  // A press anywhere but the button and the menu closes it; focus goes where that press puts it.
  const closeOutside = useRef(onClose);
  closeOutside.current = onClose;
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !within.current?.contains(target)) closeOutside.current(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [within]);
  const onKey = (event: ReactKeyboardEvent) => {
    if (holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      byKey.current = true;
      setHl((at + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1));
    } else if (event.key === 'Enter' && shown[at] && !shown[at]!.off) {
      event.preventDefault();
      event.stopPropagation();
      onPick(shown[at]!.key);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  };
  return (
    <div className={`ib-cp-picker ib-cp-rvpulls ${className}`} data-review-where-menu="" data-phone={phone ? '' : undefined} onKeyDown={onKey}>
      {phone && (
        <div className="ib-cp-pickhead">
          <button type="button" className="ib-cp-back" onClick={() => onClose(true)}>
            <Icon name="chevL" size={16} />
            Back
          </button>
          <span>{title}</span>
        </div>
      )}
      <div className="ib-cp-filter">
        <Icon name="search" size={14} />
        <input ref={input} type="text" role="combobox" aria-expanded="true" aria-controls={`ib-cp-wl-${uid}`} aria-activedescendant={shown[at] ? optionId(at) : undefined} aria-label={find} placeholder={find} autoComplete="off" spellCheck={false} value={query} onChange={(event) => (setQuery(event.target.value), setHl(0))} />
      </div>
      <div className="ib-cp-list" role="listbox" id={`ib-cp-wl-${uid}`} aria-label={title}>
        {shown.length === 0 && <div className="ib-cp-none">Nothing matches.</div>}
        {shown.map((item, i) => (
          <div key={item.key}>
            {item.cap && (i === 0 || shown[i - 1]!.cap !== item.cap) && <div className="ib-cp-cap">{item.cap}</div>}
            <div role="option" id={optionId(i)} aria-selected={i === at} aria-disabled={item.off} className={`ib-cp-opt ib-cp-rvopt${i === at && !item.off ? ' ib-hl' : ''}`} data-review-where-option={item.key} onPointerMove={() => i !== at && setHl(i)} onMouseDown={(event) => event.preventDefault()} onClick={() => !item.off && onPick(item.key)}>
              {icon && <Icon name={icon} size={14} />}
              <span className="ib-cp-op" dir="auto">{item.title}</span>
              {item.quiet && <span className="ib-cp-rvwhere">{item.quiet}</span>}
              <span className="ib-cp-check" aria-hidden="true">
                {item.key === selected && <Icon name="check" size={15} />}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
