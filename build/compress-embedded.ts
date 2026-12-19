/**
 * build:hook: the diagram engine and the sem-diff wasm, zstd-compressed for the
 * compiled CLI (apps/hook/server/embedded-zstd.ts reads them back on first use).
 * 28.4 MB of files embed as about 3 MB. The plain files stay in dist for Pi,
 * OpenCode and the release digests.
 *
 * usage: bun build/compress-embedded.ts <out dir> <file>...
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const LEVEL = 19;
const [outDir, ...files] = process.argv.slice(2);
if (!outDir || files.length === 0) throw new Error("usage: bun build/compress-embedded.ts <out dir> <file>...");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
for (const file of files) {
  const packed = Bun.zstdCompressSync(readFileSync(file), { level: LEVEL });
  writeFileSync(join(outDir, `${basename(file)}.zst`), packed);
}
