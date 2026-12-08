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
 *    `node:` or `bun:` builtin, React, or another package ("import graph");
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
import { dirname, join, relative } from "node:path";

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

const outside = mkdtempSync(join(tmpdir(), "core-phone-client-"));
mkdirSync(join(outside, "node_modules", "@plannotator"), { recursive: true });
symlinkSync(CORE, join(outside, "node_modules", "@plannotator", "core"), "dir");
writeFileSync(join(outside, "package.json"), JSON.stringify({ name: "phone-client", private: true, type: "module" }));

const resolve = (subpath: string): string => realpathSync(Bun.resolveSync(`@plannotator/core/${subpath}`, outside));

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

  test("import graph: no node: or bun: builtin, no React, no other package", () => {
    const scanner = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const bad: string[] = [];
    const visit = (file: string) => {
      if (seen.has(file) || !file.endsWith(".ts")) return;
      seen.add(file);
      // Run-time imports only: type-only imports are erased before Metro or Hermes sees the module.
      for (const { path: spec } of scanner.scanImports(readFileSync(file, "utf8"))) {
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
