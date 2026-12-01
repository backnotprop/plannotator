import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { launchEffortsFor, type InboxLaunchChoice, type InboxLaunchChoices } from '@plannotator/core/inbox-launch-choice';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon } from '../icons';
import { launchChoiceButton, launchChoiceFace, launchChoiceHasModels, launchChoiceMenuName, launchChoiceNotice, launchModelRows, modelMenuPlace, pickLaunchModel, shortLaunchModel } from './launchChoice';
import { LAUNCH_MODEL_FILTER_FROM } from './modelFilter';
import { DefaultName, ModelFilterColumn } from './LaunchChoiceMenu';

/**
 * What a new session runs, on a computer (approval "new-message-launcher-v3", V3 · Panel; shot v3-how): one quiet
 * button by Send ("opus max": the model in the text colour, the effort muted after it; "Default model"), and its menu,
 * opening upward from the foot (downward, scrolling, when there is no room above). The models as a list (OpenCode's long
 * one with "Find a model"), then a row per other setting ("Effort  max ›", OpenCode's "Variant" and "Agent") opening a
 * short list beside it. Every option the old columns offered is here (LaunchChoiceMenu.tsx keeps them for a phone).
 * Keys: ↑ ↓ within a list, → into a row's side list, ← or Escape back out of it, Escape closes; no new key.
 */
export function ModelChoice({
  choice,
  choices,
  open,
  onToggle,
  onChoice,
  onClose,
}: {
  choice: InboxLaunchChoice;
  choices: InboxLaunchChoices;
  open: boolean;
  onToggle: () => void;
  onChoice: (next: InboxLaunchChoice) => void;
  onClose: () => void;
}) {
  const words = launchChoiceButton(choice, choices);
  const face = launchChoiceFace(choice, choices);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <span className="ib-mm-at">
      <button
        ref={buttonRef}
        type="button"
        className="ib-cp-lchbtn ib-mm-btn"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`${launchChoiceMenuName(choices)}: ${words}. Change`}
        data-compose-choice={words}
        onClick={onToggle}
      >
        <span className="ib-mm-face">
          <span className="ib-mm-lead">{face.lead}</span>
          {face.shrink && <span className="ib-cp-lchdn">{face.shrink}</span>}
          {face.close && <span className="ib-mm-lead">{face.close}</span>}
          {face.quiet && <span className="ib-mm-quiet">{face.quiet}</span>}
        </span>
        <Icon name="chevD" size={13} />
      </button>
      {open && (
        <ModelMenu
          choice={choice}
          choices={choices}
          onChoice={onChoice}
          onClose={(focusButton) => {
            onClose();
            if (focusButton) buttonRef.current?.focus();
          }}
        />
      )}
    </span>
  );
}

type Side = 'effort' | 'primary_agent';
const ITEMS = 'button[role="menuitemradio"], button[role="menuitem"]';

function ModelMenu({ choice, choices, onChoice, onClose }: { choice: InboxLaunchChoice; choices: InboxLaunchChoices; onChoice: (next: InboxLaunchChoice) => void; onClose: (focusButton: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const noticeId = useId();
  const [side, setSide] = useState<Side | null>(null);
  const [place, setPlace] = useState<{ dir: 'up' | 'down'; max: number; left: boolean }>({ dir: 'up', max: 480, left: false });
  const hasModels = launchChoiceHasModels(choices);
  const models = launchModelRows(choice, choices);
  const efforts = launchEffortsFor(choices, choice.model);
  const notice = launchChoiceNotice(choices);
  const agents = choices.primary_agents ?? [];
  const filter = models.length >= LAUNCH_MODEL_FILTER_FROM;
  const effortWord = choices.effort_word;

  // Upward from the button while it fits (or above has more room); its side list beside it, on the left when the right
  // has no room (inside the window, and inside the dialog's right edge: it never hangs past the dialog) and the left has
  // room inside the window; otherwise on the right. Measured again when the window is resized while the side list is open.
  const measure = () => {
    const menu = ref.current;
    const at = menu?.parentElement?.getBoundingClientRect();
    if (!menu || !at) return;
    const next = modelMenuPlace({ above: at.top - 12, below: window.innerHeight - at.bottom - 12, height: menu.scrollHeight });
    const sideList = menu.querySelector<HTMLElement>('.ib-mm-side');
    const dialogRight = menu.closest('dialog')?.getBoundingClientRect().right;
    const edge = Math.min(window.innerWidth - 8, dialogRight || Infinity);
    const menuRect = menu.getBoundingClientRect();
    const left = !!sideList && menuRect.right + 6 + sideList.offsetWidth > edge && menuRect.left - 6 - sideList.offsetWidth >= 8;
    setPlace((was) => (was.dir === next.dir && was.max === next.max && was.left === left ? was : { ...next, left }));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(measure, [side, filter, choices.reading, choices.unread]);
  useEffect(() => {
    if (!side) return;
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side]);

  const focusIn = (list: Element | null | undefined) => {
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const field = list?.querySelector<HTMLInputElement>('[data-compose-choice-filter]');
    if (field && !touch) return field.focus();
    (list?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? list?.querySelector<HTMLButtonElement>(ITEMS))?.focus();
  };
  useEffect(() => {
    focusIn(ref.current?.querySelector('.ib-mm-main'));
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target && !ref.current?.contains(target) && !target.closest('.ib-mm-btn')) onClose(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // OpenCode's list read while the menu is open (or its failure) can take away the focused row (the filter replaces the
  // plain list): focus goes where a fresh open puts it, and is never taken from a row still in the menu.
  const kind = choices.reading ? 'reading' : choices.unread ? 'unread' : filter ? 'filter' : 'list';
  const kindWas = useRef(kind);
  useEffect(() => {
    if (kindWas.current === kind) return;
    kindWas.current = kind;
    const menu = ref.current;
    if (menu && !menu.contains(menu.ownerDocument.activeElement)) focusIn(menu.querySelector('.ib-mm-main'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  const sideRow = (which: Side) => ref.current?.querySelector<HTMLButtonElement>(`[data-compose-choice-side="${which}"]`);
  const openSide = (which: Side) => {
    setSide(which);
    requestAnimationFrame(() => focusIn(ref.current?.querySelector('.ib-mm-side')));
  };
  const closeSide = () => {
    const was = side;
    setSide(null);
    if (was) sideRow(was)?.focus();
  };

  const onKey = (event: ReactKeyboardEvent) => {
    if (isImeCompositionKey(event)) return;
    const target = event.target as HTMLElement;
    const inSide = !!target.closest('.ib-mm-side');
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (inSide || side) return closeSide();
      return onClose(true);
    }
    // ⌘↵ (Ctrl+Enter) in the menu is its Enter: the focused row (the filter picks its own), never compose's Send.
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      if (!event.defaultPrevented && target.matches(ITEMS)) target.click();
      event.preventDefault();
      return;
    }
    if (target.matches('input')) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const list = target.closest('.ib-mm-main, .ib-mm-side');
      const items = [...(list?.querySelectorAll<HTMLButtonElement>(ITEMS) ?? [])];
      const at = items.indexOf(target as HTMLButtonElement);
      if (items.length === 0) return;
      event.preventDefault();
      items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      return;
    }
    const which = target.getAttribute('data-compose-choice-side') as Side | null;
    if (event.key === 'ArrowRight' && which) {
      event.preventDefault();
      openSide(which);
    } else if (event.key === 'ArrowLeft' && inSide) {
      event.preventDefault();
      closeSide();
    }
  };

  const radio = (field: 'model' | Side, value: string | null, label: ReactNode, then: () => void) => {
    const on = (choice[field] ?? null) === value;
    return (
      <button
        key={value ?? ''}
        type="button"
        role="menuitemradio"
        aria-checked={on}
        className="ib-mm-opt"
        data-compose-choice-value={value ?? 'default'}
        title={value ?? undefined}
        aria-describedby={field === 'model' && value === null && notice ? noticeId : undefined}
        onClick={() => {
          if (field === 'model') onChoice(pickLaunchModel(choice, choices, value));
          else {
            const next = { ...choice };
            if (value === null) delete next[field];
            else next[field] = value;
            onChoice(next);
          }
          then();
        }}
      >
        <span className="ib-mm-name">{label}</span>
        <span className="ib-mm-check" aria-hidden="true">
          {on && <Icon name="check" size={15} />}
        </span>
      </button>
    );
  };
  // Only the thinking list (Pi): it is the menu.
  const effortsAlone = !hasModels;
  const sides: { which: Side; word: string; values: string[] }[] = effortsAlone
    ? []
    : [...(efforts.length > 0 ? [{ which: 'effort' as const, word: effortWord, values: efforts }] : []), ...(agents.length > 0 ? [{ which: 'primary_agent' as const, word: 'Agent', values: agents }] : [])];
  const openSideList = sides.find((s) => s.which === side) ?? null;

  return (
    <div
      ref={ref}
      className="ib-mm"
      role="menu"
      aria-label={launchChoiceMenuName(choices)}
      data-compose-choices=""
      data-dir={place.dir}
      data-side={place.left ? 'left' : undefined}
      data-filterable={filter ? '' : undefined}
      style={{ ['--ib-mm-max' as string]: `${place.max}px` }}
      onKeyDown={onKey}
    >
      <div className="ib-mm-main">
        {effortsAlone ? (
          <div className="ib-mm-list" role="group" aria-label={effortWord} data-compose-choice-menu="effort">
            {[null, ...efforts].map((value) => radio('effort', value, value ?? 'Default', () => {}))}
          </div>
        ) : filter ? (
          <ModelFilterColumn models={models} picked={choice.model ?? null} choices={choices} caption={false} onPick={(value) => onChoice(pickLaunchModel(choice, choices, value))} />
        ) : (
          <div className="ib-mm-list" role="group" aria-label="Model" data-compose-choice-menu="model">
            {[null, ...models].map((value) => radio('model', value, value === null ? <DefaultName choices={choices} /> : shortLaunchModel(value), () => {}))}
            {notice && (
              <div className="ib-mm-notice" role="menuitem" aria-disabled="true" aria-labelledby={noticeId} data-compose-choice-notice={choices.reading ? 'reading' : (choices.unread ?? '')}>
                {choices.reading ? <span className="ib-spin" aria-hidden="true" /> : <Icon name="info" size={15} />}
                <span id={noticeId}>{notice}</span>
              </div>
            )}
          </div>
        )}
        {sides.length > 0 && <div className="ib-mm-line" role="separator" />}
        {sides.map((s) => (
          <button
            key={s.which}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={side === s.which}
            className={`ib-mm-opt ib-mm-row${side === s.which ? ' ib-hl' : ''}`}
            data-compose-choice-side={s.which}
            onClick={() => (side === s.which ? closeSide() : openSide(s.which))}
          >
            <span className="ib-mm-name">{s.word}</span>
            <span className="ib-mm-val">{choice[s.which] ?? 'Default'}</span>
            <Icon name="chevR" size={13} />
          </button>
        ))}
      </div>
      {openSideList && (
        <div className="ib-mm-side" role="menu" aria-label={openSideList.word} data-compose-choice-menu={openSideList.which}>
          {[null, ...openSideList.values].map((value) => radio(openSideList.which, value, value ?? 'Default', () => onClose(true)))}
        </div>
      )}
    </div>
  );
}
