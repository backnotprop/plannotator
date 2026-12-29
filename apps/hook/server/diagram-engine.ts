/**
 * Code review's diagram engine, embedded in the compiled CLI (see
 * @plannotator/shared/diagram-engine-assets and apps/review/diagram-engine).
 *
 * `build:hook` stores the three files zstd-compressed in apps/hook/dist/embedded/
 * (build/compress-embedded.ts). They are reached through literal dynamic imports
 * with `type: "file"`, which `bun build --compile` embeds and which answer only
 * the embedded file's path; the text is decompressed on first need, off the
 * request path (the review server's `warm()`), and kept for the process. A
 * source checkout without the files keeps working: the import fails, the
 * server advertises no engine, and diagram fences show as code.
 */
import type { DiagramEngineSources } from "@plannotator/shared/diagram-engine-assets";
import { readEmbeddedZstd } from "./embedded-zstd";

let pending: Promise<DiagramEngineSources | null> | null = null;

const read = async (module: Promise<{ default: unknown }>): Promise<string> => (await readEmbeddedZstd(module)).toString("utf8");

export function loadEmbeddedDiagramEngine(): Promise<DiagramEngineSources | null> {
  pending ??= (async () => {
    try {
      const [engine, mermaid, graphviz] = await Promise.all([
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/engine.js.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/mermaid.js.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/graphviz.js.zst", { with: { type: "file" } })),
      ]);
      return { engine, mermaid, graphviz };
    } catch {
      return null;
    }
  })();
  return pending;
}
