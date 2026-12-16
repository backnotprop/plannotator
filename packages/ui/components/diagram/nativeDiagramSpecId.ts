/** A `plannotator-diagram` fence on the page, as `Viewer`'s `nativeDiagramMatch` is told about it. */
export interface NativeDiagramFence {
  blockId: string;
  /** The JSON's own `id` (`nativeDiagramSpecId`); undefined when the source does not parse or names none. */
  specId?: string;
}

/**
 * The `id` a native diagram's JSON gives itself (`{ "id": "checkout", "title": … }`), or undefined when the
 * source does not parse or names no string id. Stable across edits above the fence, unlike the block's
 * positional `block-N` id, so a host can store it with a comment and match by it (`Viewer` `nativeDiagramMatch`).
 */
export function nativeDiagramSpecId(source: string): string | undefined {
  try {
    const spec: unknown = JSON.parse(source);
    const id = spec && typeof spec === 'object' ? (spec as { id?: unknown }).id : undefined;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}
