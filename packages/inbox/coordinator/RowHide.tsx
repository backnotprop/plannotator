import { Icon } from '../icons';

/**
 * Hide, at a row's right end: a sibling of the row's own button inside its positioned `<li>`, shown while the row is
 * pointed at or focused (coordinator.css `.ib-co-hide`). A touch screen and the phone hide from the row's drop-down or
 * the goal's page instead.
 */
export function RowHide({ name, onPress }: { name: string; onPress: () => void }) {
  return (
    <button type="button" className="ib-co-hide" title="Hide" aria-label={`Hide: ${name}`} onClick={onPress}>
      <Icon name="eyeOff" size={14} />
    </button>
  );
}
