/** The Inbox sidebar's toggle glyph (ui shell `PanelLeftIcon`), mirrored for the panel on the right. */
export function PanelRightIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
      <path d="M2 12C2 8.31 2 6.47 2.81 5.16C3.11 4.68 3.49 4.25 3.92 3.92C5.08 3 6.72 3 10 3H14C17.28 3 18.92 3 20.08 3.92C20.51 4.25 20.89 4.68 21.19 5.16C22 6.47 22 8.31 22 12C22 15.69 22 17.53 21.19 18.84C20.89 19.32 20.51 19.75 20.08 20.08C18.92 21 17.28 21 14 21H10C6.72 21 5.08 21 3.92 20.08C3.49 19.75 3.11 19.32 2.81 18.84C2 17.53 2 15.69 2 12Z" stroke="currentColor" strokeWidth="2" />
      <path d="M14.5 3L14.5 21" stroke="currentColor" strokeLinejoin="round" strokeWidth="2" />
    </svg>
  );
}
