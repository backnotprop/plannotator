import { Icon } from '../icons';

/**
 * Hide, last in a row's `.ib-co-gos`, beside its quick links (the person, 2026-12-17: "any action on hover should be
 * next to each other"). A touch screen and the phone hide from the row's drop-down or the goal's page instead.
 */
export function RowHide({ name, onPress }: { name: string; onPress: () => void }) {
  return (
    <button type="button" className="ib-co-hide" title="Hide" aria-label={`Hide: ${name}`} onClick={onPress}>
      <Icon name="eyeOff" size={14} />
    </button>
  );
}
