import { Icon } from '../icons';

/**
 * A quick link at a list row's right end: ↗, with an optional word before it ("Asked ↗"). Put one or more in a
 * `.ib-co-gos` directly after the row's own button, inside its positioned `<li>`; coordinator.css shows them while the
 * row is pointed at or focused, never on a touch screen or the phone.
 */
export function RowGo({ label, title, word, onPress }: { label: string; title: string; word?: string; onPress: () => void }) {
  return (
    <button type="button" className="ib-co-go" title={title} aria-label={label} onClick={onPress}>
      {word && <span>{word}</span>}
      <Icon name="arrowUpRight" size={13} />
    </button>
  );
}
