// Attribute a non-minified Bun bundle's bytes to source packages by its `// path` module comments.
import { readFileSync } from "node:fs";
const file = process.argv[2]!;
const s = readFileSync(file, "utf8");
const lines = s.split("\n");
const byPkg = new Map<string, number>();
const byFile = new Map<string, number>();
let cur = "(prelude)";
const re = /^\/\/ ((?:\.\.\/)*(?:node_modules|packages|apps)\/[^\s]+\.(?:m?[jt]sx?|json|cjs|wasm|txt|md|html))$/;
for (const line of lines) {
  const m = re.exec(line);
  if (m) cur = m[1]!;
  const n = Buffer.byteLength(line) + 1;
  byFile.set(cur, (byFile.get(cur) ?? 0) + n);
  const p = cur.replace(/^(\.\.\/)+/, "");
  let pkg = p;
  const nm = p.lastIndexOf("node_modules/");
  if (nm >= 0) { const rest = p.slice(nm + 13).split("/"); pkg = "npm:" + (rest[0]!.startsWith("@") ? rest[0] + "/" + rest[1] : rest[0]); if (pkg === "npm:@shikijs/langs" || pkg === "npm:@shikijs/themes") pkg += "/*"; }
  else pkg = p.split("/").slice(0, 2).join("/");
  byPkg.set(pkg, (byPkg.get(pkg) ?? 0) + n);
}
const total = Buffer.byteLength(s);
console.log(`bundle ${(total / 1e6).toFixed(2)} MB`);
for (const [k, v] of [...byPkg].sort((a, b) => b[1] - a[1]).slice(0, 35)) console.log(`${(v / 1e6).toFixed(2)} MB  ${k}`);
const shiki = [...byPkg].filter(([k]) => /shiki|oniguruma/.test(k)).reduce((t, [, v]) => t + v, 0);
console.log(`shiki-related total: ${(shiki / 1e6).toFixed(2)} MB`);
console.log("largest single modules:");
for (const [k, v] of [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${(v / 1e6).toFixed(2)} MB  ${k}`);
