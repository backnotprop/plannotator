/**
 * The saved index's shape, inlined at build time. This is the one module that carries the `with { type: "macro" }`
 * import: the Bun bundler runs `inboxIndexShapeOf()` while it compiles the binary and replaces the call with the hash
 * string literal, so the binary carries the hash and never reads the sources at runtime (they are not in it). node and
 * the single-module transpile a test or a browser spec uses cannot load a macro import, so nothing in the store's
 * import graph reaches this module statically; `saved-index.ts` pulls the value in with a guarded `require`, used only
 * where that works (the binary, and Bun from source), and falls back to a sentinel everywhere else.
 */
import { inboxIndexShapeOf } from "./index-shape" with { type: "macro" };

export const INBOX_INDEX_SHAPE_HASH = inboxIndexShapeOf();
