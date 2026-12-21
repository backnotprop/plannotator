/**
 * The saved index's Bun-only half (`saved-index.ts`), passed to the store by the Inbox that opens it with an index.
 *
 * The shape is worked out from the source when the source is on disk (a run from a checkout), else read from the
 * build (`index-shape-built.ts`, a macro `bun build` runs). That module loads only when there is no source: a run
 * from source can skip the macro (Bun's transpiler cache) and leave its call undefined. Neither: no index is used.
 */
import { deserialize, serialize } from "bun:jsc";
import { inboxIndexShapeOf } from "./index-shape";
import { INBOX_INDEX_VERSION, type InboxSavedIndex } from "./saved-index";

let shape: string | null | undefined;

function shapeHash(): string | null {
  try {
    return inboxIndexShapeOf();
  } catch {}
  try {
    return (require("./index-shape-built") as typeof import("./index-shape-built")).INBOX_INDEX_BUILT_SHAPE;
  } catch {
    return null;
  }
}

export const inboxSavedIndex: InboxSavedIndex = {
  shape() {
    if (shape === undefined) {
      const hash = shapeHash();
      shape = hash ? `v${INBOX_INDEX_VERSION}:${hash}` : null;
    }
    return shape;
  },
  writer: process.execPath === import.meta.path ? process.execPath : `${process.execPath} ${import.meta.path}`,
  serialize: (value) => serialize(value, { binaryType: "nodebuffer" }) as Buffer,
  deserialize: (bytes) => deserialize(bytes),
};
