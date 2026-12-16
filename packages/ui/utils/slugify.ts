/**
 * Convert heading text into a URL-safe anchor id.
 * Strips common inline markdown so `**Install** \`bun\`` → `install-bun`.
 * Preserves unicode letters (e.g. "Café" → "café").
 */
export function slugifyHeading(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Build a blockId → anchor-id map for all headings in the doc, applying
 * GitHub's dedup convention: repeated slugs become `slug-1`, `slug-2`, etc.
 * First occurrence keeps the bare slug so stable links don't shift when a
 * later duplicate is added.
 */
export function buildHeadingSlugMap(
  blocks: Array<{ id: string; type: string; content: string }>,
): Map<string, string> {
  const map = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const block of blocks) {
    if (block.type !== 'heading') continue;
    // From the heading as written, `[^1]` included (`Title[^1]` is
    // `#title-1`, as before footnotes were drawn): hand-written links keep
    // working. Only the displayed text leaves a reference out.
    const base = slugifyHeading(block.content);
    if (!base) continue;
    const n = counts.get(base) ?? 0;
    const slug = n === 0 ? base : `${base}-${n}`;
    counts.set(base, n + 1);
    map.set(block.id, slug);
  }
  return map;
}
