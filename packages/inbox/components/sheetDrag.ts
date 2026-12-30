/**
 * When a drag down on a phone sheet's head closes it (BottomSheet.tsx, PhoneMenuSheet.tsx): past a third of the
 * sheet's height, or a flick (faster than FLICK px per ms) after 24 px. One rule, so the sheets cannot drift apart.
 */
const FLICK = 0.5;

export function dragCloses(dy: number, ms: number, height: number): boolean {
  return dy > height / 3 || (dy > 24 && dy / Math.max(1, ms) > FLICK);
}
