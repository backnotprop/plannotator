/**
 * The thread pane's mark: a list with two ticks and an open box (the owner's pick for the header button). Drawn in the
 * colour of the words around it, at the bar's icon size.
 */
export function ListCheckGlyph({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-thread-pane-glyph="">
      <path d="M2.6 4.6 4 6l2.4-2.6M2.6 9.6 4 11l2.4-2.6" />
      <rect x="2.8" y="14" width="3.4" height="3.4" rx="0.6" />
      <path d="M9.5 5h8M9.5 10h8M9.5 15.7h8" />
    </svg>
  );
}
