/**
 * A file's semantic drawing must never take the page down with it.
 *
 * The vendored Pierre fork measures and draws a semantic file's connectors
 * outside React: in the virtualizer's frame (`CodeView.render`, run from a
 * ResizeObserver or from the React wrapper's effect) and in the file's own
 * ResizeObserver (`onGeometryChange`). When the rows it drew break its own
 * rules (for example the old lines of a move are not next to each other) it
 * throws there. Uncaught, that aborts every frame of the whole All changes view
 * and, through the React path, replaces it with the error boundary.
 *
 * Every one of those paths calls the item's own `measureSemanticConnectors`
 * and `drawSemanticConnectors`, so wrapping those two methods on the one
 * FileDiff we hand a semantic diff to catches the throw for that file only;
 * the caller then draws that file plain.
 */
type ConnectorDrawing = Record<'measureSemanticConnectors' | 'drawSemanticConnectors', unknown>;
type CodeViewItems = { idToItem?: unknown };

const guarded = new WeakSet<object>();

/** Wrap one fork FileDiff's connector measure and draw; a throw goes to `onThrow` instead of up the stack. Once per instance. */
export function guardSemanticDrawing(instance: unknown, onThrow: (instance: object, error: unknown) => void): void {
  if (instance == null || typeof instance !== 'object' || guarded.has(instance)) return;
  guarded.add(instance);
  const target = instance as ConnectorDrawing;
  for (const key of ['measureSemanticConnectors', 'drawSemanticConnectors'] as const) {
    const original = target[key];
    if (typeof original !== 'function') continue;
    target[key] = function guardedConnectors(this: unknown, ...args: unknown[]) {
      try {
        return original.apply(this, args);
      } catch (error) {
        onThrow(instance, error);
        return undefined;
      }
    };
  }
}

function items(codeView: unknown): Map<unknown, { instance?: unknown }> | null {
  const map = (codeView as CodeViewItems | null | undefined)?.idToItem;
  return map instanceof Map ? (map as Map<unknown, { instance?: unknown }>) : null;
}

/** The fork's FileDiff that draws `itemId`, if the CodeView has made it. */
export function itemInstance(codeView: unknown, itemId: string): unknown {
  return items(codeView)?.get(itemId)?.instance;
}

/** The id the CodeView now holds `instance` under (ids can change after it was guarded). */
export function itemIdOf(codeView: unknown, instance: object): string | null {
  for (const [id, item] of items(codeView) ?? []) if (item?.instance === instance && typeof id === 'string') return id;
  return null;
}
