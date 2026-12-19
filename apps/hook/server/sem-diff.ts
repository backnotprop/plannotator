import type { SemDiffSources } from "@plannotator/shared/sem-diff-assets";
import { readEmbeddedZstd } from "./embedded-zstd";

let pending: Promise<SemDiffSources | null> | null = null;

const read = async (module: Promise<{ default: unknown }>): Promise<Uint8Array> => new Uint8Array(await readEmbeddedZstd(module));

export function loadEmbeddedSemDiff(): Promise<SemDiffSources | null> {
  pending ??= (async () => {
    try {
      const [runtime, typescript, tsx, python, go, rust, java, csharp, php, ruby, kotlin, swift] = await Promise.all([
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/web-tree-sitter.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-typescript.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-tsx.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-python.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-go.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-rust.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-java.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-c_sharp.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-php.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-ruby.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-kotlin.wasm.zst", { with: { type: "file" } })),
        // @ts-ignore - Bun import attribute for an embedded file
        read(import("../dist/embedded/tree-sitter-swift.wasm.zst", { with: { type: "file" } })),
      ]);
      return {
        "web-tree-sitter.wasm": runtime,
        "tree-sitter-typescript.wasm": typescript,
        "tree-sitter-tsx.wasm": tsx,
        "tree-sitter-python.wasm": python,
        "tree-sitter-go.wasm": go,
        "tree-sitter-rust.wasm": rust,
        "tree-sitter-java.wasm": java,
        "tree-sitter-c_sharp.wasm": csharp,
        "tree-sitter-php.wasm": php,
        "tree-sitter-ruby.wasm": ruby,
        "tree-sitter-kotlin.wasm": kotlin,
        "tree-sitter-swift.wasm": swift,
      };
    } catch {
      return null;
    }
  })();
  return pending;
}
