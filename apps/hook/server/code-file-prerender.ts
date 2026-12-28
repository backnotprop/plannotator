/**
 * The code-file prerender (@plannotator/server/code-file-prerender) as the
 * compiled CLI carries it. `build:hook` bundles it with Pierre and every Shiki
 * grammar and stores it zstd-compressed (build/compress-embedded.ts): 1.5 MB
 * in the binary. In the CLI's own bundle it took 25 MB, its bytecode included.
 *
 * It is unpacked and loaded (about 30 ms) when the first code file opens, and
 * kept for the process. A source checkout without the build has no file: the
 * load fails, and the page highlights the file itself.
 */
import type { CodeFilePrerender } from "@plannotator/server/code-file-prerender";
import { readEmbeddedZstd } from "./embedded-zstd";

let pending: Promise<CodeFilePrerender> | null = null;

async function load(): Promise<CodeFilePrerender> {
  // @ts-ignore - Bun import attribute for an embedded file
  const source = await readEmbeddedZstd(import("../dist/embedded/code-file-prerender.js.zst", { with: { type: "file" } }));
  const url = URL.createObjectURL(new Blob([new Uint8Array(source)], { type: "text/javascript" }));
  try {
    const module: typeof import("@plannotator/server/code-file-prerender") = await import(url);
    return module.prerenderCodeFile;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const prerenderEmbeddedCodeFile: CodeFilePrerender = async (file) => (await (pending ??= load()))(file);
