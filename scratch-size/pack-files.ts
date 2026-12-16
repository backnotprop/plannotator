// bun scratch-size/pack-files.ts zst|br FILE... : write FILE.zst / FILE.br next to each file.
import { readFileSync, writeFileSync } from "node:fs";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
const [mode, ...files] = process.argv.slice(2);
for (const f of files) {
  const b = readFileSync(f);
  const t0 = performance.now();
  const out = mode === "zst"
    ? Bun.zstdCompressSync(b, { level: 19 })
    : brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: b.length } });
  const t1 = performance.now();
  const back = mode === "zst" ? Bun.zstdDecompressSync(out) : brotliDecompressSync(out);
  const t2 = performance.now();
  if (Buffer.compare(Buffer.from(back), b) !== 0) throw new Error("round trip failed " + f);
  writeFileSync(`${f}.${mode}`, out);
  console.log(`${mode} ${f}: ${(b.length / 1e6).toFixed(2)} -> ${(out.byteLength / 1e6).toFixed(2)} MB, compress ${(t1 - t0).toFixed(0)} ms, decompress ${(t2 - t1).toFixed(1)} ms`);
}
