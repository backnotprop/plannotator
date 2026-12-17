import type { ReactNode } from 'react';
import { Icon } from '../icons';
import type { WelcomeValue } from './welcomeValue';

export interface ChoiceProps {
  value: WelcomeValue;
  onChange: (value: WelcomeValue) => void;
  machine?: string | null;
  computers?: import('./coordinatorComputers').Computers;
  setup?: boolean;
  onOpenCloud?: () => void;
}

export function WelcomeTick({ checked, label, onToggle, children }: {
  checked: boolean | 'mixed';
  label?: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} className="ib-wc-tick" onClick={onToggle}>
      <span aria-hidden="true" className="ib-wc-box">{checked === true && <Icon name="check" size={14} />}</span>
      {children}
    </button>
  );
}
