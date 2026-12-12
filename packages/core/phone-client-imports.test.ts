/**
 * What a phone client (a separate Expo app: React Native, Hermes, Metro)
 * imports from the published `@plannotator/core`, held reachable the way an
 * outside project reaches it (docs/agent-guides/mobile.md, "What the phone
 * installs from @plannotator/core").
 *
 * What can regress, and the test that says so:
 *  - a path on the list dropped from the exports map, or pointed at a file
 *    that moved ("resolves through the exports map");
 *  - a file on the list left out of the npm tarball by `files` ("ships");
 *  - an export target Metro would not pick (a condition object it does not
 *    know) ("plain targets");
 *  - a module on the list, or anything it imports at run time, reaching a
 *    `node:` or `bun:` builtin, React, or another package, or using `Buffer`,
 *    `process.`, `require`, `Bun.` (also through `globalThis` and the like)
 *    or a Bun `import.meta` field, or reaching a file the check cannot read
 *    ("import graph"; the check itself is held by fixtures in "the Node-only
 *    check" and "the import graph walk");
 *  - a module on the list touching a DOM global when it loads ("loads with no
 *    DOM").
 *
 * Resolution happens from a scratch project outside this checkout whose only
 * link to the repo is `node_modules/@plannotator/core`, so no workspace
 * alias, tsconfig path or relative path can stand in for the exports map.
 * The phone's first on-device check stays the real proof that Metro and
 * Hermes run these modules.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";

const CORE = realpathSync(import.meta.dir);
const pkg = JSON.parse(readFileSync(join(CORE, "package.json"), "utf8")) as { exports: Record<string, unknown>; files: string[] };

/** Each code path on the phone's list, with one export it uses. */
const CODE: Record<string, string> = {
  "inbox-types": "INBOX_LOCAL_SECTIONS",
  "inbox-answers": "choiceAnswer",
  "question-block": "parseQuestionAnswer",
  "inbox-questions": "inboxUrgencyOf",
  "inbox-permission": "INBOX_PERMISSION_DENY",
  "inbox-push": "inboxPushCollapseId",
  "inbox-review": "INBOX_REVIEW_CURATE_DRAWING_LINE",
  "inbox-door-version": "parseInboxAppHeader",
  "inbox-format": "formatBytes",
  "markdown-structure": "splitFrontmatter",
  crypto: "deriveRelayKeys",
  "inbox-attachments": "inboxAttachmentKindLabel",
  "inline-markdown": "stripInlineMarkup",
  "inbox-push-vectors": "inboxPushVectorPlaintexts",
  "inbox-list": "inboxListSections",
  "inbox-agent-relay-client": "callInboxThroughRelay",
  "markdown-blocks": "parseMarkdownToBlocks",
  "inbox-plan-block": "parseInboxPlanBlock",
  "inbox-plan-decisions": "inboxPlanDecisionChanges",
};

/** Each data path on the phone's list, with one key it reads. */
const DATA: Record<string, string> = {
  "contract/door.json": "routes",
  "contract/words.json": "words",
  "contract/tokens.json": "colors",
  "contract/vectors/questions.json": "cases",
  "fixtures/inbox-relay-vectors.json": "about",
  "fixtures/inbox-relay-push-v2-vectors.json": "about",
};

// The only place this test writes: a fresh folder under the OS temp dir (it removes nothing).
const TEMP = realpathSync(tmpdir());
const outside = realpathSync(mkdtempSync(join(TEMP, "core-phone-client-")));
if (!outside.startsWith(TEMP + sep)) throw new Error(`scratch folder ${outside} is not under ${TEMP}`);
mkdirSync(join(outside, "node_modules", "@plannotator"), { recursive: true });
symlinkSync(CORE, join(outside, "node_modules", "@plannotator", "core"), "dir");
writeFileSync(join(outside, "package.json"), JSON.stringify({ name: "phone-client", private: true, type: "module" }));

const resolve = (subpath: string): string => realpathSync(Bun.resolveSync(`@plannotator/core/${subpath}`, outside));

/** Global objects a module can reach a Node or Bun global through (`globalThis.Buffer`, `self.process`, …). */
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "self", "window"]);
const NODE_GLOBALS = new Set(["Buffer", "process", "Bun", "require"]);
/** `import.meta` fields only Bun or Node fill in (`url`, `env` and `resolve` are left to the bundler). */
const RUNTIME_META = new Set(["dir", "dirname", "path", "file", "filename", "main", "require"]);

/**
 * What a module's own code uses that Hermes does not have: `Buffer`, `process.…`, `require(…)` or `require.…`,
 * `Bun.…`, the same reached through `globalThis`/`global`/`self`/`window`, a Bun or Node `import.meta` field, or a
 * `node:` import (static, re-export or dynamic). Read from the syntax tree, so the words in a comment, a string,
 * a type or a property name (`x.Buffer`, `{ process: 1 }`) do not count, nor does a bare `typeof` feature test.
 */
function nodeOnlyUses(source: string): string[] {
  const file = ts.createSourceFile("module.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const inType = (node: ts.Node): boolean => {
    for (let at: ts.Node | undefined = node.parent; at; at = at.parent) if (ts.isTypeNode(at)) return true;
    return false;
  };
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && !inType(node)) {
      const parent = node.parent;
      const isName = ((ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent);
      const isObject = ts.isPropertyAccessExpression(parent) && parent.expression === node;
      const featureTest = ts.isTypeOfExpression(parent);
      if (!isName && !featureTest) {
        if (node.text === "Buffer") found.push("Buffer");
        if (node.text === "process" && isObject) found.push("process.");
        if (node.text === "Bun" && isObject) found.push("Bun.");
        if (node.text === "require" && ts.isCallExpression(parent) && parent.expression === node) found.push("require(");
        if (node.text === "require" && isObject) found.push("require.");
      }
    }
    // `globalThis.Buffer`, `global.process.env`, `self["Bun"]`: a Node or Bun global through a global object.
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression) && GLOBAL_OBJECTS.has(node.expression.text) && !ts.isTypeOfExpression(node.parent)) {
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
      if (name && NODE_GLOBALS.has(name)) found.push(`${node.expression.text}.${name}`);
    }
    if (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression) && node.expression.keywordToken === ts.SyntaxKind.ImportKeyword && RUNTIME_META.has(node.name.text)) {
      found.push(`import.meta.${node.name.text}`);
    }
    const typeOnly = (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) || (ts.isExportDeclaration(node) && node.isTypeOnly);
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && !typeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith("node:")) {
      found.push(`import ${node.moduleSpecifier.text}`);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith("node:")) {
      found.push(`import(${node.arguments[0].text})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Why the import graph walk cannot vouch for a file it reached, or undefined when it reads the file (`.ts`) or the
 * file holds no code (`.json`). A `.tsx`, `.js` or `.mjs` file is a failure, never skipped: it would run on the
 * phone unread.
 */
function unread(file: string): string | undefined {
  if (file.endsWith(".ts") || file.endsWith(".json")) return undefined;
  return "is reached at run time but is not a .ts file, so the Node-only check does not read it (make it .ts, or read it here)";
}

describe("the phone client's imports", () => {
  test("resolves through the exports map, and only through it", () => {
    for (const subpath of [...Object.keys(CODE), ...Object.keys(DATA)]) {
      expect(pkg.exports[`./${subpath}`], subpath).toBeDefined();
      expect(resolve(subpath).startsWith(CORE), subpath).toBe(true);
    }
    // A file in the package that the map does not name is not importable: the map is what resolves.
    expect(() => Bun.resolveSync("@plannotator/core/inbox-list.ts", outside)).toThrow();
  });

  test("every code path loads and has its export", async () => {
    for (const [subpath, name] of Object.entries(CODE)) {
      const mod = (await import(resolve(subpath))) as Record<string, unknown>;
      expect(mod[name], `${subpath} ${name}`).toBeDefined();
    }
    const { parseMarkdownToBlocks } = (await import(resolve("markdown-blocks"))) as typeof import("./markdown-blocks");
    expect(parseMarkdownToBlocks("# Title\n\n- one\n- two").map((b) => b.type)).toEqual(["heading", "list-item", "list-item"]);
  });

  test("every data path loads as JSON and has its key", async () => {
    for (const [subpath, key] of Object.entries(DATA)) {
      const json = (await import(resolve(subpath), { with: { type: "json" } })).default as Record<string, unknown>;
      expect(json[key], `${subpath} ${key}`).toBeDefined();
    }
  });

  test("plain targets: Metro's react-native, import and default conditions all reach each one", () => {
    for (const subpath of [...Object.keys(CODE), ...Object.keys(DATA)]) {
      const target = pkg.exports[`./${subpath}`];
      expect(typeof target, subpath).toBe("string");
      expect(target, subpath).toMatch(/^\.\/[\w./-]+\.(ts|json)$/);
    }
  });

  test("ships: the package's files field takes every file on the list, and no test file", () => {
    const include = pkg.files.filter((p) => !p.startsWith("!")).map((p) => new Bun.Glob(p));
    const exclude = pkg.files.filter((p) => p.startsWith("!")).map((p) => new Bun.Glob(p.slice(1)));
    const ships = (file: string) => include.some((g) => g.match(file)) && !exclude.some((g) => g.match(file));
    for (const subpath of [...Object.keys(CODE), ...Object.keys(DATA)]) expect(ships(relative(CORE, resolve(subpath))), subpath).toBe(true);
    expect(ships("phone-client-imports.test.ts")).toBe(false);
  });

  test("the Node-only check finds each Node or Bun use, and only real uses", () => {
    expect(nodeOnlyUses('const b = Buffer.from("x", "base64");')).toEqual(["Buffer"]);
    expect(nodeOnlyUses("const home = process.env.HOME;")).toEqual(["process."]);
    expect(nodeOnlyUses('const fs = require("fs");')).toEqual(["require("]);
    expect(nodeOnlyUses('const t = await Bun.file("x").text();')).toEqual(["Bun."]);
    expect(nodeOnlyUses('import { readFileSync } from "node:fs";')).toEqual(["import node:fs"]);
    expect(nodeOnlyUses('export { join } from "node:path";')).toEqual(["import node:path"]);
    expect(nodeOnlyUses('const os = await import("node:os");')).toEqual(["import(node:os)"]);
    expect(nodeOnlyUses("const B = globalThis.Buffer ?? Buffer;")).toEqual(["globalThis.Buffer", "Buffer"]);
    expect(nodeOnlyUses('const p = require.resolve("x");')).toEqual(["require."]);
    // Through a global object, by dot or by a quoted name.
    expect(nodeOnlyUses("const env = globalThis.process.env;")).toEqual(["globalThis.process"]);
    expect(nodeOnlyUses("const v = global.process.version;")).toEqual(["global.process"]);
    expect(nodeOnlyUses('const b = self.Buffer.from("x");')).toEqual(["self.Buffer"]);
    expect(nodeOnlyUses("const r = window.require;")).toEqual(["window.require"]);
    expect(nodeOnlyUses('const f = globalThis.Bun.file("x");')).toEqual(["globalThis.Bun"]);
    expect(nodeOnlyUses('const B = globalThis["Buffer"];')).toEqual(["globalThis.Buffer"]);
    // Bun's and Node's own import.meta fields.
    expect(nodeOnlyUses("const d = import.meta.dir;")).toEqual(["import.meta.dir"]);
    expect(nodeOnlyUses("const p = import.meta.path;")).toEqual(["import.meta.path"]);
    expect(nodeOnlyUses("const f = import.meta.file;")).toEqual(["import.meta.file"]);
    expect(nodeOnlyUses("if (import.meta.main) run();")).toEqual(["import.meta.main"]);
    // The same words where they do not run on the device.
    const clean = [
      '// Buffer.from(b64, "base64"), process.env, require("fs"), Bun.file, import "node:fs"',
      '/** as Buffer reads it */ const words = "Buffer process.env require( Bun. node:fs";',
      "const x = { process: 1, Buffer: 2, Bun: 3 }; const y = x.Buffer + x.process;",
      'import type { Stats } from "node:fs";',
      "type T = Buffer; let n: typeof process | undefined;",
      'const ok = typeof process === "undefined";',
      'const hasBuffer = typeof Buffer !== "undefined" && typeof globalThis.Buffer === "function";',
      "const w = globalThis.fetch; const s = self.crypto; const u = new URL(import.meta.url); const e = import.meta.env;",
      "const o = { globalThis: 1 }; const q = o.globalThis;",
    ].join("\n");
    expect(nodeOnlyUses(clean)).toEqual([]);
  });

  test("the import graph walk fails on a reachable file it cannot read, and reads .ts and .json", () => {
    for (const file of ["/x/view.tsx", "/x/legacy.js", "/x/esm.mjs", "/x/common.cjs"]) expect(unread(file), file).toBeDefined();
    for (const file of ["/x/inbox-list.ts", "/x/contract/door.json"]) expect(unread(file), file).toBeUndefined();
  });

  test("import graph: no node: or bun: builtin, no React, no other package, no Node-only global", () => {
    const scanner = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const bad: string[] = [];
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const why = unread(file);
      if (why) bad.push(`${relative(CORE, file)} ${why}`);
      if (why || file.endsWith(".json")) return;
      const source = readFileSync(file, "utf8");
      for (const use of nodeOnlyUses(source)) bad.push(`${relative(CORE, file)} uses ${use}`);
      // Run-time imports only: type-only imports are erased before Metro or Hermes sees the module.
      for (const { path: spec } of scanner.scanImports(source)) {
        if (spec.startsWith(".")) visit(realpathSync(Bun.resolveSync(spec, dirname(file))));
        else if (spec.startsWith("@plannotator/core/")) visit(resolve(spec.slice("@plannotator/core/".length)));
        else bad.push(`${relative(CORE, file)} imports ${spec}`);
      }
    };
    for (const subpath of Object.keys(CODE)) visit(resolve(subpath));
    expect(bad).toEqual([]);
    expect(seen.size).toBeGreaterThanOrEqual(Object.keys(CODE).length);
  });

  test("loads with no DOM: nothing on the list touches document or window at load", async () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
    for (const subpath of Object.keys(CODE)) {
      // A fresh copy per module, so each module's own top level runs here.
      await expect(import(`${resolve(subpath)}?phone=${subpath}`), subpath).resolves.toBeDefined();
    }
  });
});
