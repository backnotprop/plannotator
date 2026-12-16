// Part 3: per-asset gzip (what a browser on http://127.0.0.1 accepts), and one shared pack across the three pages.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
const MARKER = "<plaintext hidden><!--plannotator:packed-assets-->";
const mb = (n: number) => (n / 1e6).toFixed(2);
const seen = new Map<string, Buffer>();
let shells = 0;
mkdirSync("/tmp/shared", { recursive: true });
for (const f of ["index.html", "review.html", "inbox.html"]) {
  const s = readFileSync(`apps/hook/dist/${f}`, "utf8");
  const at = s.indexOf(MARKER), idxAt = at + MARKER.length, dataAt = s.indexOf("\n", idxAt) + 1;
  const index = JSON.parse(s.slice(idxAt, dataAt - 1)) as Record<string, { start: number; end: number; base64?: true }>;
  shells += Buffer.byteLength(s.slice(0, dataAt));
  let gz = Buffer.byteLength(s.slice(0, dataAt)), raw = gz;
  for (const [p, e] of Object.entries(index)) {
    const c = s.slice(dataAt + e.start, dataAt + e.end);
    const b = e.base64 ? Buffer.from(c, "base64") : Buffer.from(c, "utf8");
    raw += b.length;
    gz += e.base64 ? b.length : gzipSync(b, { level: 9 }).length;
    seen.set(createHash("sha1").update(b).digest("hex"), b);
  }
  console.log(`${f}: assets raw (no base64) ${mb(raw)} MB; per-asset gzip-9 pack ${mb(gz)} MB`);
}
const uniq = [...seen.values()];
const rawU = uniq.reduce((t, b) => t + b.length, 0);
const all = Buffer.concat(uniq);
writeFileSync("/tmp/shared/assets.bin", all);
console.log(`one shared pack for all three pages: ${uniq.length} unique assets, ${mb(rawU)} MB raw + ${mb(shells)} MB shells+indexes`);
console.log(`   zstd-19 of the shared pack ${mb(Bun.zstdCompressSync(all, { level: 19 }).byteLength)} MB; per-asset gzip-9 ${mb(uniq.reduce((t, b) => t + gzipSync(b, { level: 9 }).length, 0))} MB; per-asset brotli-11 ${mb(uniq.reduce((t, b) => t + brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length, 0))} MB`);
