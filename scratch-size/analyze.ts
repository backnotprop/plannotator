// Size analysis of the built pages and embedded files (scratch, not for main).
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { brotliCompressSync, gzipSync, constants } from "node:zlib";
import { join, basename } from "node:path";

const MARKER = "<plaintext hidden><!--plannotator:packed-assets-->";
const dist = "apps/hook/dist";
const pages = { plan: "index.html", review: "review.html", inbox: "inbox.html" } as const;
const mb = (n: number) => (n / 1e6).toFixed(2);
const zst = (b: Uint8Array, level = 19) => Bun.zstdCompressSync(b, { level }).byteLength;
const br = (b: Uint8Array) => brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 24 } }).byteLength;
const gz = (b: Uint8Array) => gzipSync(b, { level: 9 }).byteLength;

type Asset = { page: string; path: string; type: string; base64: boolean; stored: number; raw: number; hash: string; cat: string; text?: string };
const all: Asset[] = [];

function category(path: string, type: string, text: string | undefined): string {
  if (type.startsWith("font/")) return "font";
  if (type.startsWith("image/")) return "image";
  if (type.includes("wasm")) return "wasm";
  if (type.includes("css")) return "css";
  if (!text) return "other-binary";
  const n = path.toLowerCase();
  if (text.includes('"tokenColors"') || text.includes("tokenColors:")) return "shiki-theme";
  if (text.includes('"scopeName"') || text.includes("scopeName:")) return "shiki-lang";
  for (const k of ["mermaid", "katex", "cytoscape", "graphviz", "elk", "dagre", "excalidraw", "tldraw", "pdf", "onig", "xterm", "d3"]) if (n.includes(k)) return "js:" + k;
  return "js:other";
}

console.log("## Pages (as embedded)");
for (const [page, file] of Object.entries(pages)) {
  const full = join(dist, file);
  const bytes = readFileSync(full);
  const s = bytes.toString("utf8");
  const at = s.indexOf(MARKER);
  const html = at < 0 ? s : s.slice(0, at);
  const idxAt = at + MARKER.length;
  const dataAt = s.indexOf("\n", idxAt) + 1;
  const index = at < 0 ? {} : (JSON.parse(s.slice(idxAt, dataAt - 1)) as Record<string, { type: string; start: number; end: number; base64?: true }>);
  let nonLatin1 = false;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 255) { nonLatin1 = true; break; }
  console.log(`${page}: file ${mb(bytes.length)} MB, html shell ${mb(Buffer.byteLength(html))} MB, index ${mb(dataAt - idxAt)} MB, ${Object.keys(index).length} assets, JS string ${nonLatin1 ? "UTF-16 (2 bytes/char)" : "Latin-1"} = ${mb(s.length * (nonLatin1 ? 2 : 1))} MB in memory`);
  console.log(`   compressed whole file: gzip-9 ${mb(gz(bytes))}  zstd-19 ${mb(zst(bytes))}  zstd-3 ${mb(zst(bytes, 3))}  brotli-11 ${mb(br(bytes))}`);
  for (const [path, e] of Object.entries(index)) {
    const content = s.slice(dataAt + e.start, dataAt + e.end);
    const stored = Buffer.byteLength(content);
    const rawBuf = e.base64 ? Buffer.from(content, "base64") : Buffer.from(content, "utf8");
    const text = e.base64 ? undefined : content;
    all.push({ page, path, type: e.type, base64: !!e.base64, stored, raw: rawBuf.length, hash: createHash("sha1").update(rawBuf).digest("hex"), cat: category(path, e.type, text), text });
  }
  // unreferenced assets: name never appears in the shell or any other asset of the same page
  const mine = all.filter((a) => a.page === page);
  const corpus = html + mine.filter((a) => a.text).map((a) => a.text).join("\n");
  const dead = mine.filter((a) => {
    const name = basename(a.path);
    const first = corpus.indexOf(name);
    if (first < 0) return true;
    // referenced only by itself?
    const others = html + mine.filter((b) => b !== a && b.text).map((b) => b.text).join("\n");
    return !others.includes(name);
  });
  console.log(`   unreferenced in ${page}: ${dead.length} assets, ${mb(dead.reduce((t, a) => t + a.stored, 0))} MB${dead.length ? ": " + dead.slice(0, 25).map((a) => `${basename(a.path)} (${mb(a.stored)})`).join(", ") : ""}`);
  const b64 = mine.filter((a) => a.base64);
  console.log(`   base64 assets: ${b64.length}, stored ${mb(b64.reduce((t, a) => t + a.stored, 0))} MB for ${mb(b64.reduce((t, a) => t + a.raw, 0))} MB raw`);
  // per-asset precompressed (serve packed bytes straight): brotli each text asset, binary as raw
  let perAssetBr = Buffer.byteLength(html), perAssetZ = Buffer.byteLength(html);
  for (const a of mine) {
    if (a.text) { const b = Buffer.from(a.text); perAssetBr += br(b); perAssetZ += zst(b); }
    else { perAssetBr += a.raw; perAssetZ += a.raw; }
  }
  console.log(`   per-asset precompressed pack: brotli-11 ${mb(perAssetBr)} MB, zstd-19 ${mb(perAssetZ)} MB (binary assets raw, no base64)`);
}

console.log("\n## By category per page (stored MB, count)");
const cats = [...new Set(all.map((a) => a.cat))].sort();
console.log("cat | " + Object.keys(pages).join(" | "));
for (const c of cats) {
  console.log(`${c} | ` + Object.keys(pages).map((p) => { const xs = all.filter((a) => a.page === p && a.cat === c); return `${mb(xs.reduce((t, a) => t + a.stored, 0))} (${xs.length})`; }).join(" | "));
}

console.log("\n## Duplicates across pages (same content)");
const byHash = new Map<string, Asset[]>();
for (const a of all) byHash.set(a.hash, [...(byHash.get(a.hash) ?? []), a]);
let dupBytes = 0; const dupByCat = new Map<string, number>();
for (const xs of byHash.values()) {
  const pagesWith = new Set(xs.map((a) => a.page));
  if (pagesWith.size > 1) {
    const extra = xs[0]!.stored * (pagesWith.size - 1);
    dupBytes += extra; dupByCat.set(xs[0]!.cat, (dupByCat.get(xs[0]!.cat) ?? 0) + extra);
  }
}
console.log(`bytes that are a second/third copy of an asset in another page: ${mb(dupBytes)} MB`);
for (const [c, n] of [...dupByCat].sort((a, b) => b[1] - a[1])) console.log(`   ${c}: ${mb(n)} MB`);
// same name stem, different bytes (e.g. the same Shiki grammar built into different chunks)
const stem = (p: string) => basename(p).replace(/-[A-Za-z0-9_-]{8}(\.[a-z0-9]+)$/, "$1");
const byStem = new Map<string, Asset[]>();
for (const a of all) byStem.set(stem(a.path), [...(byStem.get(stem(a.path)) ?? []), a]);
let sameNameDiff = 0;
for (const xs of byStem.values()) { const hs = new Set(xs.map((a) => a.hash)); const ps = new Set(xs.map((a) => a.page)); if (ps.size > 1 && hs.size > 1) sameNameDiff += xs.slice(1).reduce((t, a) => t + a.stored, 0); }
console.log(`same file name in several pages but different bytes: ${mb(sameNameDiff)} MB (upper bound of near-duplicates)`);

console.log("\n## Largest assets (stored MB, pages)");
const uniq = [...byHash.values()].map((xs) => ({ a: xs[0]!, pages: [...new Set(xs.map((x) => x.page))].join("+") })).sort((x, y) => y.a.stored - x.a.stored);
for (const { a, pages } of uniq.slice(0, 40)) console.log(`${mb(a.stored)}  ${a.cat}  ${basename(a.path)}  [${pages}]`);

console.log("\n## Shiki languages: count and size, unique across pages");
const langs = uniq.filter((u) => u.a.cat === "shiki-lang");
const themes = uniq.filter((u) => u.a.cat === "shiki-theme");
console.log(`languages: ${langs.length} unique chunks, ${mb(langs.reduce((t, u) => t + u.a.stored, 0))} MB unique; all copies ${mb(all.filter((a) => a.cat === "shiki-lang").reduce((t, a) => t + a.stored, 0))} MB`);
console.log(`themes: ${themes.length} unique chunks, ${mb(themes.reduce((t, u) => t + u.a.stored, 0))} MB unique; all copies ${mb(all.filter((a) => a.cat === "shiki-theme").reduce((t, a) => t + a.stored, 0))} MB`);
const COMMON = ["typescript", "tsx", "javascript", "jsx", "json", "jsonc", "markdown", "md", "python", "go", "rust", "java", "c", "cpp", "csharp", "shellscript", "bash", "shell", "yaml", "toml", "html", "css", "scss", "sql", "ruby", "php", "kotlin", "swift", "diff", "dockerfile", "xml", "graphql", "vue", "svelte", "lua", "make", "ini", "dotenv", "regexp", "astro", "objective-c", "dart", "scala", "elixir", "zig", "terraform", "hcl", "proto", "powershell", "r", "perl", "haskell", "clojure", "nix", "less", "angular-html", "angular-ts", "mdx", "latex", "tex", "csv", "log", "groovy", "glsl", "wasm", "fish", "zsh", "nginx", "cmake", "erlang", "ocaml", "fsharp", "julia", "vb", "matlab", "asm", "solidity"];
const rare = langs.filter((u) => !COMMON.includes(stem(u.a.path).replace(/\.js$/, "")));
console.log(`grammars outside a list of ${COMMON.length} common languages: ${rare.length}, ${mb(rare.reduce((t, u) => t + u.a.stored * u.pages.split("+").length, 0))} MB across all copies`);
console.log(`largest grammars: ${langs.slice(0, 25).map((u) => `${stem(u.a.path)} ${mb(u.a.stored)}`).join(", ")}`);

console.log("\n## Other embedded files");
for (const dir of ["diagram-engine", "sem-diff"]) {
  const d = join(dist, dir);
  if (!existsSync(d)) { console.log(`${dir}: missing`); continue; }
  let t = 0, tz = 0, tb = 0, tg = 0;
  for (const f of readdirSync(d)) {
    const b = readFileSync(join(d, f)); const z = zst(b), bb = br(b), g = gz(b);
    t += b.length; tz += z; tb += bb; tg += g;
    console.log(`   ${dir}/${f}: ${mb(b.length)} MB, gzip ${mb(g)}, zstd-19 ${mb(z)}, brotli ${mb(bb)}`);
  }
  console.log(`${dir} total: ${mb(t)} MB, gzip ${mb(tg)}, zstd-19 ${mb(tz)}, brotli ${mb(tb)}`);
}
for (const f of ["redline.html", "surface.html"]) { const p = join(dist, f); if (existsSync(p)) console.log(`dist/${f}: ${mb(statSync(p).size)} MB (embedded? see bunfs list)`); }
