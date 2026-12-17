/**
 * Lean headers, two versions for the owner to pick from pictures (packages/inbox/leanHeaders.css):
 * 'a' every header on a computer one height, one title size, one icon size; 'b' that, and a file's own
 * bar keeps its name, ⋯ and × while its other controls stay quiet until pointed at. '' is today's.
 */
export const LEAN_HEADERS: '' | 'a' | 'b' = 'b';

/** B is A and more: the root carries both words, so A's rules apply to it as well. */
export function applyLeanHeaders(root: HTMLElement, version: '' | 'a' | 'b' = LEAN_HEADERS): void {
  if (version) root.setAttribute('data-lean', version === 'b' ? 'a b' : 'a');
  else root.removeAttribute('data-lean');
}
