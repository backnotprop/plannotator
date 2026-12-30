/**
 * The Inbox's one fold chevron (owner, 2026-12-14: "no left-sided carets"). A foldable row or heading lines up
 * with its siblings, the whole row opens and closes on a click, and this small chevron sits right after the
 * label and count: hidden until the row is hovered or has keyboard focus, pointing right closed and down open.
 * A phone has no hover, so there it shows only while the row is open.
 *
 * Put `data-fold-row` on the element whose hover should show it (the row's button, or the wrapper around it) and
 * this after its label and count. The look lives in inbox.css (`.ib-fold-chev`). Purely visual: the row's own button
 * carries `aria-expanded`. In a `<details>` put both on its `<summary>` and leave `open` out: the browser holds it.
 */
import { PlanIcon } from './planIcons';

export function FoldChev({ open }: { open?: boolean }) {
  return (
    <span className="ib-fold-chev" data-open={open ? '' : undefined} aria-hidden="true">
      <PlanIcon name="chevR" />
    </span>
  );
}
