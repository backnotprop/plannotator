import { formatCount } from '../format';
import { Icon } from '../icons';

/**
 * The fold at the end of a machine's caption in the Agents section (machineFolds.ts): the section heading's own tail
 * (Sidebar.tsx SectionHeader), its chevron turned down while the machine's agents show, and while they are folded how
 * many agents that machine has, so a folded machine never hides them silently. As on a heading, the chevron takes the
 * count's place on hover and keyboard focus, and on a phone both show. A sibling of the caption's own button, which
 * stays that machine's filter (two controls side by side, never one inside the other, as Projects' heading and its
 * order). Enter and Space press it, as a heading; no shortcut.
 */
export function MachineFold(props: { machineId: string; name: string; open: boolean; count: number; controls: string; onToggle: () => void }) {
  const label = props.open ? `Agents on ${props.name}` : `Agents on ${props.name}, ${formatCount(props.count)}`;
  return (
    <button type="button" className="ib-agents-fold" aria-label={label} aria-expanded={props.open} aria-controls={props.controls} data-agents-fold={props.machineId} onClick={props.onToggle}>
      <span className="ib-side-sec-tail">
        {!props.open && <span className="ib-n">{formatCount(props.count)}</span>}
        <Icon name="chevR" className="ib-side-sec-chev" />
      </span>
    </button>
  );
}
