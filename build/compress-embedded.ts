/**
 * build:hook: files the compiled CLI embeds zstd-compressed and reads back on
 * first use: the diagram engine and the sem-diff wasm (level 19, about 28 MB
 * to 3 MB; apps/hook/server/embedded-zstd.ts), and the three built pages
 * (level 12, about 91 MB to 21 MB, 1 s to compress; level 19 saves 1.6 MB
 * more for 13 s per build). The plain files stay in dist for Pi, OpenCode and
 * the release digests.
 *
 * usage: bun build/compress-embedded.ts <out dir> [--level <n>] <file>...
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const at = args.indexOf("--level");
const level = at === -1 ? 19 : Number(args.splice(at, 2)[1]);
const [outDir, ...files] = args;
if (!outDir || files.length === 0 || !Number.isInteger(level)) throw new Error("usage: bun build/compress-embedded.ts <out dir> [--level <n>] <file>...");
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
for (const file of files) {
  const packed = Bun.zstdCompressSync(readFileSync(file), { level });
  writeFileSync(join(outDir, `${basename(file)}.zst`), packed);
}
