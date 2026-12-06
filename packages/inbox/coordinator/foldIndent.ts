/**
 * A slight indent for a coordinator's threads while its row is unfolded (CoordinatorFoldRow.tsx), so it is clear where
 * they end. Padding only, inside each row, so a row's own fill (hover, the open look, a pick) still spans it whole.
 * The rows are the list's own (InboxList.tsx draws them), so the unfolded row says which they are in its own small
 * stylesheet, by thread: each row shape's own left padding (inbox.css, picks.css), the indent added.
 */
export const FOLD_INDENT_PX = 16;

const quoted = (id: string) => `"${id.replace(/["\\]/g, '\\$&')}"`;

export function foldIndentCss(ids: readonly string[]): string {
  if (ids.length === 0) return '';
  const at = (picking: boolean) => `.pn-inbox ${picking ? '.ib-listcol[data-picking] ' : ''}.ib-lbody > .ib-group > `;
  // A computer's row in its wrapper (`.ib-rw[data-row]`), a phone's straight in the group.
  const wrap = (picking: boolean) => `${at(picking)}:is(${ids.map((id) => `.ib-rw[data-row=${quoted(id)}]`).join(', ')})`;
  const phone = (picking: boolean) => `${at(picking)}:is(${ids.map((id) => `.ib-mrow[data-thread-id=${quoted(id)}]`).join(', ')})`;
  const plus = (px: number) => `padding-left: ${px + FOLD_INDENT_PX}px;`;
  return [
    `${wrap(false)} > :is(.ib-row, .ib-nrow) { ${plus(12)} }`,
    `${wrap(false)} > .ib-nrow[data-lm-av] { ${plus(56)} }`,
    `${wrap(true)} > :is(.ib-row, .ib-nrow) { ${plus(42)} }`,
    `${phone(false)} { ${plus(16)} }`,
    `${phone(false)}[data-lm-av] { ${plus(56)} }`,
    `${phone(true)} { ${plus(48)} }`,
  ].join('\n');
}
