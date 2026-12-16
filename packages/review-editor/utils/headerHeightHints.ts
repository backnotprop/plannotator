/** `listWidth`: the width a file card is laid out in, once the list has one (0 before). */
export type HeaderHeightHint = (itemId: string, path: string, listWidth: number) => number | undefined;

export function collectHeaderHeightHints(
  items: Iterable<readonly [itemId: string, path: string]>,
  hint: HeaderHeightHint | undefined,
  listWidth = 0,
): Map<string, number> {
  const hints = new Map<string, number>();
  if (!hint) return hints;
  for (const [itemId, path] of items) {
    const height = hint(itemId, path, listWidth);
    if (height != null && Number.isFinite(height) && height > 0) hints.set(itemId, Math.ceil(height));
  }
  return hints;
}

export function headerHeightFor(
  itemId: string,
  sources: {
    measured: ReadonlyMap<string, number>;
    measuredOnce: ReadonlySet<string>;
    hints: ReadonlyMap<string, number>;
    baseHeight: number;
    /** A collapsed card is its header alone (or what it measured collapsed); never the picture's hint. */
    collapsed?: { measured: number | undefined } | null;
  },
): number {
  if (sources.collapsed) return sources.collapsed.measured ?? sources.baseHeight;
  const measured = sources.measured.get(itemId);
  if (measured != null) return measured;
  if (sources.measuredOnce.has(itemId)) return sources.baseHeight;
  return sources.hints.get(itemId) ?? sources.baseHeight;
}

/**
 * Returns `ids` plus `extra` plus every item id of the files in `paths`. Returns `ids` itself when nothing is added.
 */
export function withItemsAt(
  ids: ReadonlySet<string>,
  extra: Iterable<string>,
  paths: ReadonlySet<string>,
  filePathToItemIds: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  const atPaths = [...filePathToItemIds].filter(([path]) => paths.has(path)).flatMap(([, itemIds]) => itemIds);
  const next = new Set([...ids, ...extra, ...atPaths]);
  return next.size === ids.size ? ids : next;
}
