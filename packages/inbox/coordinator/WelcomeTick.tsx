import type { ReactNode } from 'react';
import { PickMark } from '../components/PickBar';
import type { WelcomeValue } from './welcomeValue';

export interface ChoiceProps {
  value: WelcomeValue;
  onChange: (value: WelcomeValue) => void;
  machine?: string | null;
  computers?: import('./coordinatorComputers').Computers;
  setup?: boolean;
}

export function WelcomeTick({ checked, label, onToggle, children }: {
  checked: boolean | 'mixed';
  label?: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} className="ib-wc-tick" onClick={onToggle}>
      <PickMark on={checked === true} some={checked === 'mixed'} />
      {children}
    </button>
  );
}
