/**
 * A choice on the coordinator's page (CoordinatorPage.tsx): the Inbox's own choice list, as the review settings'
 * (reviewSettings/InboxReviewControls.tsx `Select`): a quiet button naming the choice (its mark first, a light chevron
 * after) that opens the Inbox menu with a check on the chosen one. Drawn inside the window's root, as every Inbox menu
 * is, so the root's styles reach it. On a phone it is the bottom sheet every Inbox menu is there, titled by its label.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { usePhone } from '../phone';

export interface PickOption<T extends string> {
  value: T;
  label: string;
  mark?: ReactNode;
}

export function CoordinatorPick<T extends string>({ label, value, options, onChange, id, summary }: { label: string; value: T; options: PickOption<T>[]; onChange: (next: T) => void; id?: string; summary?: ReactNode }) {
  const phone = usePhone();
  const ref = useRef<HTMLButtonElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const found = ref.current?.closest<HTMLElement>('.pn-inbox') ?? null;
    if (found !== root) setRoot(found);
  });
  const chosen = options.find((opt) => opt.value === value);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger ref={ref} id={id} className="ib-co-pick" aria-label={`${label}: ${chosen?.label ?? value}`} data-co-pick={value}>
        {summary ?? <>{chosen?.mark}<span className="ib-co-pickl">{chosen?.label ?? value}</span></>}
        <Icon name="chevD" size={13} />
      </Menu.Trigger>
      <Menu.Portal container={root ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label={label} data-summary={summary != null ? '' : undefined}>
            {/* The popup is named already (aria-label): the title is for the eye only. */}
            {phone && (
              <div className="ib-pm-title" aria-hidden="true">
                {label}
              </div>
            )}
            <Menu.RadioGroup value={value} onValueChange={(next: T) => onChange(next)}>
              {options.map((opt) => (
                <Menu.RadioItem key={opt.value} value={opt.value} closeOnClick className="ib-pmi" label={opt.label} data-co-option={opt.value}>
                  {opt.value === value ? <Icon name="check" size={13} /> : <span className="ib-pmi-slot" aria-hidden="true" />}
                  {summary != null && opt.mark}
                  <span className="ib-co-pickl" dir="auto">{opt.label}</span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
