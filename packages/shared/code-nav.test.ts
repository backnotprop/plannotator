import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRgArgs,
  isCodeNavPathAllowed,
  resolveCodeNav,
  buildSignature,
  classifyMatch,
  classifyMatchDetailed,
  rankLocations,
  parseRgJsonOutput,
  normalizeRgPath,
  resolveCodeNavHover,
  resetRgCache,
  scanDocComment,
  validateCodeNavRequest,
  extractChangedFiles,
  type CodeNavLocation,
  type CodeNavRuntime,
} from "./code-nav";

// ---------------------------------------------------------------------------
// classifyMatch
// ---------------------------------------------------------------------------

describe("classifyMatch", () => {
  describe("TypeScript/JavaScript", () => {
    const lang = "typescript";

    test("function declaration", () => {
      expect(classifyMatch("function startServer(", "startServer", lang)).toBe("definition");
    });

    test("async function declaration", () => {
      expect(classifyMatch("export async function startServer(", "startServer", lang)).toBe("definition");
    });

    test("export function", () => {
      expect(classifyMatch("export function handleRequest(", "handleRequest", lang)).toBe("definition");
    });

    test("const assignment", () => {
      expect(classifyMatch("const startServer = async () => {", "startServer", lang)).toBe("definition");
    });

    test("let assignment", () => {
      expect(classifyMatch("let counter = 0;", "counter", lang)).toBe("definition");
    });

    test("class declaration", () => {
      expect(classifyMatch("export class ReviewServer {", "ReviewServer", lang)).toBe("definition");
    });

    test("interface declaration", () => {
      expect(classifyMatch("export interface CodeNavRequest {", "CodeNavRequest", lang)).toBe("definition");
    });

    test("type declaration", () => {
      expect(classifyMatch("type DiffType = 'unified' | 'split';", "DiffType", lang)).toBe("definition");
    });

    test("enum declaration", () => {
      expect(classifyMatch("enum Status {", "Status", lang)).toBe("definition");
    });

    test("method in class/object", () => {
      expect(classifyMatch("  async handleRequest(", "handleRequest", lang)).toBe("definition");
    });

    test("plain reference (function call)", () => {
      expect(classifyMatch("  const result = startServer(config);", "startServer", lang)).toBe("reference");
    });

    test("bare indented call is not a definition", () => {
      expect(classifyMatch("  startServer(config);", "startServer", lang)).toBe("reference");
    });

    test("indented call in if/return is not a definition", () => {
      expect(classifyMatch("    return startServer(config);", "startServer", lang)).toBe("reference");
    });

    test("plain reference (import)", () => {
      expect(classifyMatch('import { startServer } from "./server";', "startServer", lang)).toBe("reference");
    });

    test("const with type annotation", () => {
      expect(classifyMatch("const runtime: CodeNavRuntime = {", "runtime", lang)).toBe("definition");
    });
  });

  describe("Python", () => {
    const lang = "python";

    test("def function", () => {
      expect(classifyMatch("def handle_request(self, req):", "handle_request", lang)).toBe("definition");
    });

    test("class declaration", () => {
      expect(classifyMatch("class ReviewServer:", "ReviewServer", lang)).toBe("definition");
    });

    test("top-level assignment", () => {
      expect(classifyMatch("DEFAULT_PORT = 8080", "DEFAULT_PORT", lang)).toBe("definition");
    });

    test("plain reference", () => {
      expect(classifyMatch("  server = ReviewServer()", "ReviewServer", lang)).toBe("reference");
    });
  });

  describe("Go", () => {
    const lang = "go";

    test("func declaration", () => {
      expect(classifyMatch("func StartServer(config Config) error {", "StartServer", lang)).toBe("definition");
    });

    test("method declaration", () => {
      expect(classifyMatch("func (s *Server) StartServer() error {", "StartServer", lang)).toBe("definition");
    });

    test("type declaration", () => {
      expect(classifyMatch("type Config struct {", "Config", lang)).toBe("definition");
    });

    test("plain reference", () => {
      expect(classifyMatch("  err := StartServer(cfg)", "StartServer", lang)).toBe("reference");
    });
  });

  describe("Rust", () => {
    const lang = "rust";

    test("fn declaration", () => {
      expect(classifyMatch("fn start_server() -> Result<()> {", "start_server", lang)).toBe("definition");
    });

    test("pub fn declaration", () => {
      expect(classifyMatch("pub fn start_server(config: Config) {", "start_server", lang)).toBe("definition");
    });

    test("struct declaration", () => {
      expect(classifyMatch("pub struct Config {", "Config", lang)).toBe("definition");
    });

    test("enum declaration", () => {
      expect(classifyMatch("pub enum Status {", "Status", lang)).toBe("definition");
    });

    test("trait declaration", () => {
      expect(classifyMatch("pub trait Handler {", "Handler", lang)).toBe("definition");
    });

    test("plain reference", () => {
      expect(classifyMatch("  let server = start_server(config);", "start_server", lang)).toBe("reference");
    });
  });

  describe("generic fallback", () => {
    test("function keyword (unknown language)", () => {
      expect(classifyMatch("function startServer(", "startServer")).toBe("definition");
    });

    test("class keyword (unknown language)", () => {
      expect(classifyMatch("class MyClass {", "MyClass")).toBe("definition");
    });

    test("const keyword (unknown language)", () => {
      expect(classifyMatch("const PORT = 8080;", "PORT")).toBe("definition");
    });

    test("no definition pattern matches", () => {
      expect(classifyMatch("  startServer(config);", "startServer")).toBe("reference");
    });
  });

  describe("edge cases", () => {
    test("regex metacharacter in symbol ($)", () => {
      expect(classifyMatch("const $el = document.querySelector('div');", "$el", "typescript")).toBe("definition");
    });

    test("regex metacharacter in symbol (.)", () => {
      expect(classifyMatch("  obj.method();", "obj.method")).toBe("reference");
    });
  });
});

// ---------------------------------------------------------------------------
// rankLocations
// ---------------------------------------------------------------------------

describe("rankLocations", () => {
  function loc(overrides: Partial<CodeNavLocation>): CodeNavLocation {
    return {
      kind: "reference",
      confidence: "possible",
      filePath: "src/other.ts",
      line: 1,
      column: 0,
      snippet: "some code",
      ...overrides,
    };
  }

  test("same file ranks first", () => {
    const locations = [
      loc({ filePath: "src/other.ts", line: 10 }),
      loc({ filePath: "src/main.ts", line: 5 }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(result.references[0].filePath).toBe("src/main.ts");
  });

  test("changed files rank above non-changed", () => {
    const locations = [
      loc({ filePath: "lib/utils.ts" }),
      loc({ filePath: "src/changed.ts" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: ["src/changed.ts"],
      isTestFile: false,
    });
    expect(result.references[0].filePath).toBe("src/changed.ts");
  });

  // The set rankLocations receives is extractChangedFiles' output. Git quotes
  // non-ASCII path bytes, and a quoted header used to yield no changed files at
  // all, so the file whose change the review is about lost its boost.
  test("a C-quoted changed path still gets the changed-file boost", () => {
    const changedFiles = extractChangedFiles(
      `diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"`,
    );
    const result = rankLocations(
      [
        loc({ filePath: "lib/utils.ts" }),
        loc({ filePath: "café.ts" }),
      ],
      {
        sourceFilePath: "src/main.ts",
        changedFiles,
        isTestFile: false,
      },
    );
    expect(result.references[0].filePath).toBe("café.ts");
  });

  test("definitions rank above references in same tier", () => {
    const locations = [
      loc({ filePath: "src/a.ts", kind: "reference" }),
      loc({ filePath: "src/a.ts", kind: "definition", confidence: "likely" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(result.definitions).toHaveLength(1);
    expect(result.references).toHaveLength(1);
  });

  describe("keepDefinitions", () => {
    const context = { sourceFilePath: "src/main.ts", changedFiles: [], isTestFile: false, keepDefinitions: true };
    const uses = (n: number) =>
      Array.from({ length: n }, (_, i) => loc({ filePath: "src/main.ts", line: i + 1 }));
    const def = (filePath: string, line = 1) =>
      loc({ filePath, line, kind: "definition", confidence: "likely" });
    const defs = (n: number, dir = "lib") => Array.from({ length: n }, (_, i) => def(`${dir}/d${i}.ts`));
    const paths = (locations: CodeNavLocation[]) => locations.map((l) => l.filePath);

    for (const [found, kept] of [[0, 0], [1, 1], [5, 5], [6, 5]]) {
      test(`50 uses, ${found} definition(s) elsewhere: keeps ${kept}`, () => {
        for (const locations of [[...uses(50), ...defs(found)], [...defs(found), ...uses(50)]]) {
          const result = rankLocations(locations, context);
          expect(paths(result.definitions)).toEqual(paths(defs(kept)));
          expect(result.references.map((l) => l.line)).toEqual(uses(50 - kept).map((l) => l.line));
          expect(result.capped).toBe(found > 0);
        }
      });
    }

    test("the origin's own comes first and does not hide the others", () => {
      const result = rankLocations([...uses(50), ...defs(1), def("src/main.ts", 99)], context);
      expect(paths(result.definitions)).toEqual(["src/main.ts", "lib/d0.ts"]);
    });

    test("many in the origin leave room for references", () => {
      const own = Array.from({ length: 60 }, (_, i) => def("src/main.ts", 100 + i));
      const result = rankLocations([...uses(50), ...own], context);
      expect(result.definitions.map((l) => l.line)).toEqual([100, 101, 102, 103, 104]);
      expect(result.references).toHaveLength(45);
    });

    test("stays within a cap smaller than the room", () => {
      const result = rankLocations([...uses(50), ...defs(8)], context, 3);
      expect(result.definitions).toHaveLength(3);
      expect(result.references).toHaveLength(0);
    });

    test("off: the ranking alone decides", () => {
      const result = rankLocations([...uses(50), ...defs(8)], { ...context, keepDefinitions: false });
      expect(result.definitions).toEqual([]);
      expect(result.references).toHaveLength(50);
    });
  });

  test("test files demoted when source is not a test", () => {
    const locations = [
      loc({ filePath: "src/__tests__/main.test.ts", kind: "reference" }),
      loc({ filePath: "src/utils.ts", kind: "reference" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(result.references[0].filePath).toBe("src/utils.ts");
  });

  test("test files NOT demoted when source is a test", () => {
    const locations = [
      loc({ filePath: "src/__tests__/main.test.ts", kind: "reference" }),
      loc({ filePath: "src/utils.ts", kind: "reference" }),
    ];
    const result = rankLocations(locations, {
      sourceFilePath: "src/__tests__/other.test.ts",
      changedFiles: [],
      isTestFile: true,
    });
    expect(result.references[0].filePath).toBe("src/__tests__/main.test.ts");
  });

  test("caps results", () => {
    const locations = Array.from({ length: 100 }, (_, i) =>
      loc({ filePath: `src/file${i}.ts`, line: i }),
    );
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    }, 10);
    expect(result.references).toHaveLength(10);
    expect(result.capped).toBe(true);
  });

  test("not capped when under limit", () => {
    const locations = [loc({}), loc({})];
    const result = rankLocations(locations, {
      sourceFilePath: "src/main.ts",
      changedFiles: [],
      isTestFile: false,
    });
    expect(result.capped).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildRgArgs
// ---------------------------------------------------------------------------

describe("buildRgArgs", () => {
  test("includes --json flag", () => {
    const args = buildRgArgs("mySymbol");
    expect(args).toContain("--json");
  });

  test("includes --word-regexp", () => {
    const args = buildRgArgs("mySymbol");
    expect(args).toContain("--word-regexp");
  });

  test("includes glob exclusions for node_modules", () => {
    const args = buildRgArgs("mySymbol");
    const nodeModulesIdx = args.indexOf("!node_modules");
    expect(nodeModulesIdx).toBeGreaterThan(-1);
  });

  test("escapes regex metacharacters", () => {
    const args = buildRgArgs("$scope");
    const patternIdx = args.indexOf("--") + 1;
    expect(args[patternIdx]).toContain("\\$scope");
  });

  test("includes max-count", () => {
    const args = buildRgArgs("x");
    const idx = args.indexOf("--max-count");
    expect(idx).toBeGreaterThan(-1);
    expect(args[idx + 1]).toBe("50");
  });

  test("searches from current directory", () => {
    const args = buildRgArgs("x");
    expect(args[args.length - 1]).toBe(".");
  });

  test("adds --type filter for known language", () => {
    const args = buildRgArgs("x", "typescript");
    const typeIdx = args.indexOf("--type");
    expect(typeIdx).toBeGreaterThan(-1);
    expect(args[typeIdx + 1]).toBe("ts");
  });

  test("no --type filter for unknown language", () => {
    const args = buildRgArgs("x", "brainfuck");
    expect(args).not.toContain("--type");
  });

  test("no --type filter when language is undefined", () => {
    const args = buildRgArgs("x");
    expect(args).not.toContain("--type");
  });
});

describe("normalizeRgPath", () => {
  test("converts Windows rg paths to forward slashes without the leading .\\", () => {
    expect(normalizeRgPath(".\\src\\definition.ts", "win32")).toBe("src/definition.ts");
  });

  test("leaves backslashes alone on other platforms", () => {
    expect(normalizeRgPath("./src/a\\b.ts", "linux")).toBe("src/a\\b.ts");
  });

  test("still strips a leading ./", () => {
    expect(normalizeRgPath("./src/a.ts", "win32")).toBe("src/a.ts");
  });
});

// ---------------------------------------------------------------------------
// parseRgJsonOutput
// ---------------------------------------------------------------------------

describe("parseRgJsonOutput", () => {
  test("parses match lines", () => {
    const lines = [
      JSON.stringify({
        type: "match",
        data: {
          path: { text: "src/server.ts" },
          lines: { text: "export function startServer() {\n" },
          line_number: 42,
          submatches: [{ start: 16, end: 27, match: { text: "startServer" } }],
        },
      }),
      JSON.stringify({ type: "summary", data: {} }),
    ].join("\n");

    const result = parseRgJsonOutput(lines, "startServer", "typescript");
    expect(result).toHaveLength(1);
    expect(result[0].filePath).toBe("src/server.ts");
    expect(result[0].line).toBe(42);
    expect(result[0].column).toBe(16);
    expect(result[0].kind).toBe("definition");
    expect(result[0].confidence).toBe("likely");
  });

  test("classifies references correctly", () => {
    const lines = JSON.stringify({
      type: "match",
      data: {
        path: { text: "src/index.ts" },
        lines: { text: "  const s = startServer();\n" },
        line_number: 10,
        submatches: [{ start: 14, end: 25, match: { text: "startServer" } }],
      },
    });

    const result = parseRgJsonOutput(lines, "startServer", "typescript");
    expect(result[0].kind).toBe("reference");
    expect(result[0].confidence).toBe("possible");
  });

  test("skips non-JSON lines", () => {
    const result = parseRgJsonOutput("not json\n\n", "x");
    expect(result).toHaveLength(0);
  });

  test("strips leading ./ from file paths", () => {
    const line = JSON.stringify({
      type: "match",
      data: {
        path: { text: "./src/server.ts" },
        lines: { text: "  startServer();\n" },
        line_number: 10,
        submatches: [{ start: 2, end: 13, match: { text: "startServer" } }],
      },
    });
    const result = parseRgJsonOutput(line, "startServer");
    expect(result[0].filePath).toBe("src/server.ts");
  });

  test("skips non-match type lines", () => {
    const line = JSON.stringify({ type: "begin", data: { path: { text: "a.ts" } } });
    const result = parseRgJsonOutput(line, "x");
    expect(result).toHaveLength(0);
  });

  // Both platforms are named, so the Windows rows run on every CI host.
  for (const [platform, printed, origin] of [
    ["win32", ".\\src\\pay\\charge.js", "src/pay/charge.js"],
    ["win32", "./src/pay/charge.js", "src/pay/charge.js"],
    ["linux", "./src/pay/charge.js", "src/pay/charge.js"],
    ["linux", "./src/pay\\charge.js", "src/pay\\charge.js"],
  ]) {
    test(`keeps the origin file past the cap when rg prints ${printed} on ${platform}`, () => {
      const row = (text: string, line_number: number) =>
        JSON.stringify({
          type: "match",
          data: {
            path: { text },
            lines: { text: "  charge(total);\n" },
            line_number,
            submatches: [{ start: 2, end: 8, match: { text: "charge" } }],
          },
        });
      const separator = printed.startsWith("./") ? "/" : "\\";
      const others = Array.from({ length: 600 }, (_, i) =>
        row([".", "other", `f${i}.js`].join(separator), 1),
      );
      const stdout = [...others, row(printed, 7), row(printed, 9)].join("\n");

      const result = parseRgJsonOutput(stdout, "charge", "javascript", origin, platform);
      expect(result).toHaveLength(500);
      expect(result.slice(0, 2).map((loc) => [loc.filePath, loc.line])).toEqual([
        [origin, 7],
        [origin, 9],
      ]);
      expect(result[2].filePath).toBe("other/f0.js");
    });
  }

  // Line 5 names the origin with forward slashes, so it is parsed here with or
  // without the backslash form; lines 3 and 4 only with it.
  test("a row that is not valid UTF-8 past the cap leaves the rest of the search on Windows", () => {
    const row = (path: object, lines: object, line_number: number) =>
      JSON.stringify({
        type: "match",
        data: { path, lines, line_number, submatches: [{ start: 2, end: 8 }] },
      });
    const text = { text: "  charge(total);\n" };
    const others = Array.from({ length: 600 }, (_, i) => row({ text: `.\\other\\f${i}.js` }, text, 1));
    const origin = [
      // `// café` in Latin-1, as rg reports it.
      row({ text: ".\\src\\pay.js" }, { bytes: "Ly8gY2Fm6Qo=" }, 3),
      row({ text: ".\\src\\pay.js" }, text, 4),
      row({ bytes: "LlxzcmNccGF56S5qcw==" }, { text: "// ./src/pay.js charge\n" }, 5),
      row({ text: ".\\src\\pay.js" }, text, 6),
    ];
    const result = parseRgJsonOutput([...others, ...origin].join("\n"), "charge", "javascript", "src/pay.js", "win32");
    expect(result).toHaveLength(500);
    expect(result.filter((loc) => loc.filePath === "src/pay.js").map((loc) => loc.line)).toEqual([4, 6]);
  });

  test("a line or path that is not valid UTF-8 leaves the other matches", () => {
    const row = (path: object, lines: object, line_number: number) =>
      JSON.stringify({
        type: "match",
        data: { path, lines, line_number, submatches: [{ start: 9, end: 15 }] },
      });
    const stdout = [
      // `function charge() {} // café` in Latin-1, as rg reports it.
      row({ text: "./legacy.js" }, { bytes: "ZnVuY3Rpb24gY2hhcmdlKCkge30gLy8gY2Fm6Qo=" }, 1),
      row({ text: "./src/pay.js" }, { text: "export function charge() {\n" }, 42),
      // A file name that is not valid UTF-8.
      row({ bytes: "Zm9v6S5qcw==" }, { text: "function charge() {}\n" }, 3),
    ].join("\n");
    const result = parseRgJsonOutput(stdout, "charge", "javascript");
    expect(result.map((loc) => [loc.filePath, loc.line, loc.kind, loc.snippet])).toEqual([
      ["legacy.js", 1, "definition", "function charge() {} // caf�"],
      ["src/pay.js", 42, "definition", "export function charge() {"],
    ]);
  });

  test("truncates long snippets", () => {
    const longLine = "x".repeat(300);
    const line = JSON.stringify({
      type: "match",
      data: {
        path: { text: "a.ts" },
        lines: { text: longLine },
        line_number: 1,
        submatches: [{ start: 0, end: 1 }],
      },
    });
    const result = parseRgJsonOutput(line, "x");
    expect(result[0].snippet.length).toBeLessThanOrEqual(201);
  });
});

// ---------------------------------------------------------------------------
// validateCodeNavRequest
// ---------------------------------------------------------------------------

describe("validateCodeNavRequest", () => {
  const valid = {
    symbol: "startServer",
    filePath: "src/server.ts",
    line: 42,
    charStart: 10,
    side: "new" as const,
    language: "typescript",
  };

  test("accepts valid request", () => {
    expect(validateCodeNavRequest(valid)).toBeNull();
  });

  test("rejects null body", () => {
    expect(validateCodeNavRequest(null)).toBe("Invalid request body");
  });

  test("rejects empty symbol", () => {
    expect(validateCodeNavRequest({ ...valid, symbol: "" })).toBe("Missing or empty symbol");
  });

  test("rejects missing filePath", () => {
    expect(validateCodeNavRequest({ ...valid, filePath: "" })).toBe("Missing filePath");
  });

  test("rejects directory traversal", () => {
    expect(validateCodeNavRequest({ ...valid, filePath: "../etc/passwd" })).toBe("Invalid filePath");
  });

  test("rejects absolute path", () => {
    expect(validateCodeNavRequest({ ...valid, filePath: "/etc/passwd" })).toBe("Invalid filePath");
  });

  test("rejects invalid side", () => {
    expect(validateCodeNavRequest({ ...valid, side: "both" })).toBe("side must be 'old' or 'new'");
  });
});

// ---------------------------------------------------------------------------
// extractChangedFiles
// ---------------------------------------------------------------------------

describe("extractChangedFiles", () => {
  test("extracts paths from unified diff", () => {
    const patch = `diff --git a/src/server.ts b/src/server.ts
--- a/src/server.ts
+++ b/src/server.ts
@@ -1,3 +1,3 @@
diff --git a/src/utils.ts b/src/utils.ts
--- a/src/utils.ts
+++ b/src/utils.ts`;

    const result = extractChangedFiles(patch);
    expect(result).toEqual(["src/server.ts", "src/utils.ts"]);
  });

  test("extracts both old and new paths for renames", () => {
    const patch = `diff --git a/src/oldName.ts b/src/newName.ts
similarity index 95%
rename from src/oldName.ts
rename to src/newName.ts`;

    const result = extractChangedFiles(patch);
    expect(result).toContain("src/oldName.ts");
    expect(result).toContain("src/newName.ts");
  });

  test.each([
    ['diff --git a/cafe.ts "b/caf\\303\\251.ts"', "cafe.ts", '"caf\\303\\251.ts"', ["cafe.ts", "café.ts"]],
    ['diff --git "a/caf\\303\\251.ts" b/cafe menu.ts', '"caf\\303\\251.ts"', "cafe menu.ts", ["café.ts", "cafe menu.ts"]],
  ])("extracts both paths for a rename with one quoted side: %s", (header, from, to, paths) => {
    const patch = [header, "similarity index 100%", `rename from ${from}`, `rename to ${to}`].join("\n");

    expect(extractChangedFiles(patch)).toEqual(paths);
  });

  test("reads a modified file whose name holds ' b/' as one path", () => {
    const patch = ["diff --git a/x b/y.ts b/x b/y.ts", "--- a/x b/y.ts", "+++ b/x b/y.ts", "@@ -1 +1 @@"].join("\n");

    expect(extractChangedFiles(patch)).toEqual(["x b/y.ts"]);
  });

  test("reads a CRLF header's paths without the trailing CR", () => {
    const CR = String.fromCharCode(13);
    const patch = [`diff --git a/src/old.ts b/src/new.ts${CR}`, `index 1111111..2222222 100644${CR}`, "@@ -1 +1 @@"].join("\n");

    expect(extractChangedFiles(patch)).toEqual(["src/old.ts", "src/new.ts"]);
  });

  test("deduplicates when paths are the same", () => {
    const patch = `diff --git a/src/server.ts b/src/server.ts
--- a/src/server.ts
+++ b/src/server.ts`;

    const result = extractChangedFiles(patch);
    expect(result).toEqual(["src/server.ts"]);
  });

  test("returns empty for null patch", () => {
    expect(extractChangedFiles(null)).toEqual([]);
  });

  test("returns empty for empty string", () => {
    expect(extractChangedFiles("")).toEqual([]);
  });

  // Git quotes non-ASCII path bytes by default (core.quotePath), so an accented
  // renamed file arrives as octal escapes on BOTH sides of the header.
  test("decodes the C-quoted paths git writes for non-ASCII names", () => {
    const patch = `diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251-renamed.ts"
similarity index 100%
rename from "caf\\303\\251.ts"
rename to "caf\\303\\251-renamed.ts"`;

    expect(extractChangedFiles(patch)).toEqual([
      "café.ts",
      "café-renamed.ts",
    ]);
  });
});

// ---------------------------------------------------------------------------
// classifyMatchDetailed — the kind the classifier used to discard
// ---------------------------------------------------------------------------

describe("classifyMatchDetailed", () => {
  // One case per kind the tables can produce. A pattern-table edit that
  // silently reclassifies (splitting `const|let|var` the wrong way, dropping
  // go's receiver form) fails here rather than shipping a wrong badge.
  const cases: Array<[string, string, string | undefined, string | null]> = [
    ["export function charge(amount) {", "charge", "typescript", "function"],
    ["const MAX_ATTEMPTS = 3;", "MAX_ATTEMPTS", "typescript", "const"],
    ["let attempts = 0;", "attempts", "typescript", "variable"],
    ["export class Gateway {", "Gateway", "typescript", "class"],
    ["export interface Payment {", "Payment", "typescript", "interface"],
    ["export type Money = number;", "Money", "typescript", "type"],
    ["enum Status {", "Status", "typescript", "enum"],
    ["  private charge(amount: number) {", "charge", "typescript", "method"],
    ["def charge(amount):", "charge", "python", "function"],
    ["class Gateway:", "Gateway", "python", "class"],
    ["MAX_ATTEMPTS = 3", "MAX_ATTEMPTS", "python", "variable"],
    ["func Charge(amount int) error {", "Charge", "go", "function"],
    ["func (g *Gateway) Charge(amount int) error {", "Charge", "go", "method"],
    ["type Gateway struct {", "Gateway", "go", "type"],
    ["pub fn charge(amount: u64) {", "charge", "rust", "function"],
    ["pub struct Gateway {", "Gateway", "rust", "struct"],
    ["pub trait Payable {", "Payable", "rust", "trait"],
    ["pub mod retry;", "retry", "rust", "module"],
    // Generic fallback keeps working for languages with no table.
    ["fn charge(amount) {", "charge", undefined, "function"],
    ["charge(42);", "charge", "typescript", null],
  ];

  for (const [snippet, symbol, language, symbolKind] of cases) {
    test(`${language ?? "generic"}: ${snippet.trim()}`, () => {
      const result = classifyMatchDetailed(snippet, symbol, language);
      expect(result.symbolKind).toBe(symbolKind as never);
      expect(result.kind).toBe(symbolKind === null ? "reference" : "definition");
      // The thin wrapper must keep agreeing with the detailed classifier.
      expect(classifyMatch(snippet, symbol, language)).toBe(result.kind);
    });
  }
});

// ---------------------------------------------------------------------------
// scanDocComment — conservative by construction
// ---------------------------------------------------------------------------

describe("scanDocComment", () => {
  test("typescript: JSDoc block directly above the definition", () => {
    const lines = [
      "/**",
      " * Charges the card.",
      " * Idempotent when a key is supplied.",
      " */",
      "export function charge(amount, key) {",
    ];
    expect(scanDocComment(lines, 4, "typescript")).toBe(
      "Charges the card.\nIdempotent when a key is supplied.",
    );
  });

  test("typescript: contiguous // run directly above", () => {
    const lines = ["// Charges the card.", "// Retries on 5xx.", "function charge() {}"];
    expect(scanDocComment(lines, 2, "javascript")).toBe(
      "Charges the card.\nRetries on 5xx.",
    );
  });

  test("typescript: a plain /* */ block is not documentation", () => {
    const lines = ["/*", " * charge(1)", " */", "function charge() {}"];
    expect(scanDocComment(lines, 3, "typescript")).toBeNull();
  });

  test("python: the docstring below wins over a # run above", () => {
    const lines = [
      "# internal helper",
      "def charge(amount):",
      '    """Charge the card."""',
      "    pass",
    ];
    expect(scanDocComment(lines, 1, "python")).toBe("Charge the card.");
  });

  test("python: decorators between a # run and the def do not break it", () => {
    const lines = ["# Charge the card.", "@retry(3)", "@traced", "def charge(amount):", "    pass"];
    expect(scanDocComment(lines, 3, "python")).toBe("Charge the card.");
  });

  test("python: multi-line docstring is collected to its closing quotes", () => {
    const lines = [
      "def charge(amount):",
      "    '''",
      "    Charge the card.",
      "    Raises on decline.",
      "    '''",
      "    pass",
    ];
    expect(scanDocComment(lines, 0, "python")).toBe(
      "Charge the card.\nRaises on decline.",
    );
  });

  test("go: the godoc run above the declaration", () => {
    const lines = ["// Charge bills the card.", "func Charge(amount int) error {"];
    expect(scanDocComment(lines, 1, "go")).toBe("Charge bills the card.");
  });

  test("rust: /// run above, looking through #[attr] lines", () => {
    const lines = [
      "/// Charge the card.",
      "#[inline]",
      "#[allow(dead_code)]",
      "pub fn charge(amount: u64) {",
    ];
    expect(scanDocComment(lines, 3, "rust")).toBe("Charge the card.");
  });

  test("rust: a plain // comment is not a doc comment", () => {
    const lines = ["// scratch note", "pub fn charge(amount: u64) {"];
    expect(scanDocComment(lines, 1, "rust")).toBeNull();
  });

  test("a blank line between comment and definition breaks the association", () => {
    const lines = ["// Charges the card.", "", "function charge() {}"];
    expect(scanDocComment(lines, 2, "typescript")).toBeNull();
  });

  test("unknown or absent language never guesses", () => {
    const lines = ["// Charges the card.", "sub charge {"];
    expect(scanDocComment(lines, 1, "perl")).toBeNull();
    expect(scanDocComment(lines, 1, undefined)).toBeNull();
  });

  // Tooling directives are addressed to a linter, never to a reader. Left in,
  // they become the card's doc paragraph — the exact "garbage over nothing"
  // failure this scan exists to prevent, and the most common comment line
  // sitting directly above a definition in a real codebase.
  test("a lone tooling directive is not documentation", () => {
    const cases: Array<[string[], string | undefined]> = [
      [["// eslint-disable-next-line no-console", "function charge() {}"], "typescript"],
      [["// eslint-disable-line @typescript-eslint/no-explicit-any", "function charge() {}"], "typescript"],
      [["// @ts-expect-error upstream types are wrong", "function charge() {}"], "typescript"],
      [["// @ts-ignore", "function charge() {}"], "typescript"],
      [["// @ts-nocheck", "function charge() {}"], "typescript"],
      [["// prettier-ignore", "function charge() {}"], "typescript"],
      [["// biome-ignore lint/suspicious/noExplicitAny: legacy", "function charge() {}"], "typescript"],
      [["/* istanbul ignore next */", "function charge() {}"], "typescript"],
      [["/// <reference types=\"node\" />", "function charge() {}"], "typescript"],
      [["# noqa: E501", "def charge(amount):", "    pass"], "python"],
      [["# type: ignore[arg-type]", "def charge(amount):", "    pass"], "python"],
      [["// istanbul ignore next", "func Charge() {}"], "go"],
    ];
    for (const [lines, language] of cases) {
      expect(scanDocComment(lines, lines.length - (language === "python" ? 2 : 1), language)).toBeNull();
    }
  });

  test("a directive above real prose is dropped, the prose survives", () => {
    const lines = [
      "// eslint-disable-next-line no-console",
      "// @ts-expect-error",
      "// Charges the card.",
      "// Retries on 5xx.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 4, "typescript")).toBe(
      "Charges the card.\nRetries on 5xx.",
    );
  });

  test("a directive below the prose is dropped too, and only it", () => {
    // The commonest real position: the directive sits on the line directly
    // above the definition, which is the TRAILING end of the collected run.
    // A leading-only strip would leak it onto the end of the paragraph.
    const lines = [
      "// Charges the card.",
      "// Retries on 5xx.",
      "// eslint-disable-next-line no-console",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 3, "typescript")).toBe(
      "Charges the card.\nRetries on 5xx.",
    );
  });

  test("directives at both ends are dropped, prose between them survives", () => {
    const lines = [
      "// @ts-nocheck",
      "// Charges the card.",
      "// prettier-ignore",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 3, "typescript")).toBe("Charges the card.");
  });

  test("a directive between two sentences is left alone", () => {
    // Only the ends are trimmed: cutting inside prose would mean deciding
    // what the surrounding sentences meant.
    const lines = [
      "// Charges the card.",
      "// eslint-disable-next-line no-console",
      "// Retries on 5xx.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 3, "typescript")).toBe(
      "Charges the card.\neslint-disable-next-line no-console\nRetries on 5xx.",
    );
  });

  test("a JSDoc block whose body is only directives yields nothing", () => {
    const lines = [
      "/**",
      " * eslint-disable no-console",
      " * @ts-nocheck",
      " */",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 4, "typescript")).toBeNull();
  });

  test("prose that merely mentions a directive is untouched", () => {
    // Only a LEADING run of directives is stripped, and only lines that ARE
    // one: a sentence about eslint is still documentation.
    const lines = [
      "// Callers must keep the eslint-disable in sync with this list.",
      "function charge() {}",
    ];
    expect(scanDocComment(lines, 1, "typescript")).toBe(
      "Callers must keep the eslint-disable in sync with this list.",
    );
  });

  test("decoration with no letters is rejected", () => {
    const lines = ["// ----------------", "// ================", "function charge() {}"];
    expect(scanDocComment(lines, 2, "typescript")).toBeNull();
  });

  test("caps at 10 lines and marks the truncation", () => {
    const comment = Array.from({ length: 14 }, (_, i) => `// line ${i + 1}`);
    const result = scanDocComment([...comment, "function charge() {}"], 14, "typescript");
    expect(result).not.toBeNull();
    expect(result!.split("\n")).toHaveLength(10);
    expect(result!.endsWith("…")).toBe(true);
  });

  test("caps at 600 characters", () => {
    const lines = [`// ${"a".repeat(900)}`, "function charge() {}"];
    const result = scanDocComment(lines, 1, "typescript");
    expect(result!.length).toBe(601); // 600 + the truncation marker
  });

  test("an out-of-range definition line scans nothing", () => {
    expect(scanDocComment(["function charge() {}"], 9, "typescript")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// buildSignature — bounded read-ahead
// ---------------------------------------------------------------------------

describe("buildSignature", () => {
  test("a balanced line is the signature on its own", () => {
    const lines = ["export function charge(amount, key) {", "  return 1;"];
    expect(buildSignature(lines, 0)).toEqual({
      text: "export function charge(amount, key) {",
      approximate: true,
    });
  });

  test("reads ahead until the parens balance", () => {
    const lines = ["function charge(", "  amount,", ") {"];
    expect(buildSignature(lines, 0)?.text).toBe("function charge( amount, ) {");
  });

  test("stops after two read-ahead lines even when unbalanced", () => {
    const lines = ["function charge(", "  a,", "  b,", "  c,", ") {"];
    // Unbounded read-ahead would swallow the rest of the file.
    expect(buildSignature(lines, 0)?.text).toBe("function charge( a, b,");
  });

  test("caps at 300 characters", () => {
    const result = buildSignature([`const x = "${"y".repeat(500)}";`], 0);
    expect(result!.text.length).toBe(301); // 300 + the truncation marker
  });

  test("a blank or missing line has no signature", () => {
    expect(buildSignature(["   "], 0)).toBeNull();
    expect(buildSignature([], 0)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// resolveCodeNavHover
// ---------------------------------------------------------------------------

function rgMatch(filePath: string, line: number, text: string, start = 0): string {
  return JSON.stringify({
    type: "match",
    data: {
      path: { text: filePath },
      lines: { text },
      line_number: line,
      submatches: [{ start, end: start + 6 }],
    },
  });
}

function stubRuntime(stdout: string, files?: Record<string, string>): CodeNavRuntime {
  return {
    async runCommand(_command, args) {
      if (args[0] === "--version") return { stdout: "rg 14", stderr: "", exitCode: 0 };
      return { stdout, stderr: "", exitCode: 0 };
    },
    ...(files ? { readFile: async (path: string) => files[path] ?? null } : {}),
  };
}

const HOVER_REQUEST = {
  symbol: "charge",
  filePath: "src/pay.js",
  line: 4,
  charStart: 16,
  side: "new" as const,
  language: "javascript",
};

describe("resolveCodeNavHover", () => {
  for (const originFirst of [false, true]) {
    test(`keeps the hovered file when repository matches exceed the parse cap (origin first: ${originFirst})`, async () => {
      resetRgCache();
      const origin = rgMatch("./src/pay.js", 2, "function charge(amount) {", 9);
      const others = Array.from({ length: 600 }, (_, i) =>
        rgMatch(`./other/f${i}.js`, 1, "function charge(amount) {", 9),
      );
      const stdout = (originFirst ? [origin, ...others] : [...others, origin]).join("\n");
      const runtime = stubRuntime(stdout);

      const hover = await resolveCodeNavHover(runtime, HOVER_REQUEST, "/repo", []);
      expect(hover.definition?.filePath).toBe("src/pay.js");
      expect(hover.definition?.line).toBe(2);
      expect(hover.capped).toBe(true);
      const resolved = await resolveCodeNav(runtime, HOVER_REQUEST, "/repo", []);
      expect(resolved.definitions[0]?.filePath).toBe("src/pay.js");
      expect(resolved.definitions.length + resolved.references.length).toBe(50);
    });
  }

  test("enriches the top definition from the file the runtime reads", async () => {
    resetRgCache();
    const source = [
      "// Charges the card.",
      "export function charge(amount, key) {",
      "  return 1;",
      "}",
    ].join("\n");
    const runtime = stubRuntime(
      [
        rgMatch("./src/pay.js", 2, "export function charge(amount, key) {", 16),
        rgMatch("./src/checkout.js", 12, "  charge(total);", 2),
        rgMatch("./src/queue.js", 19, "  charge(total);", 2),
      ].join("\n"),
      { "src/pay.js": source },
    );

    const result = await resolveCodeNavHover(runtime, HOVER_REQUEST, "/repo", []);

    expect(result.backend).toBe("search");
    expect(result.source).toBe("search");
    expect(result.symbol).toBe("charge");
    expect(result.definition).not.toBeNull();
    expect(result.definition!.filePath).toBe("src/pay.js");
    expect(result.definition!.line).toBe(2);
    expect(result.definition!.symbolKind).toBe("function");
    expect(result.definition!.signature).toBe("export function charge(amount, key) {");
    expect(result.definition!.signatureApproximate).toBe(true);
    expect(result.definition!.doc).toBe("Charges the card.");
    // Declared in the shape for a later tier, deliberately unpopulated: the
    // card renders the signature, so source lines nothing reads are pure cost.
    expect(result.definition!.preview).toBeNull();
    expect(result.definition!.otherCandidateCount).toBe(0);
    expect(result.alternateDefinition).toBeNull();
    expect(result.references).toHaveLength(2);
    expect(result.referenceCount).toBe(2);
    expect(result.capped).toBe(false);
  });

  test("a runtime without readFile keeps the definition and drops the enrichments", async () => {
    resetRgCache();
    const runtime = stubRuntime(
      rgMatch("./src/pay.js", 2, "export function charge(amount, key) {", 16),
    );

    const result = await resolveCodeNavHover(runtime, HOVER_REQUEST, "/repo", []);

    expect(result.definition!.line).toBe(2);
    expect(result.definition!.symbolKind).toBe("function");
    expect(result.definition!.signature).toBeNull();
    expect(result.definition!.signatureApproximate).toBe(false);
    expect(result.definition!.doc).toBeNull();
    expect(result.definition!.preview).toBeNull();
  });

  test("names the runner-up at exactly two candidates, and never beyond", async () => {
    resetRgCache();
    const two = stubRuntime(
      [
        rgMatch("./src/pay.js", 2, "function charge(a) {", 9),
        rgMatch("./src/legacy.js", 31, "function charge(a) {", 9),
      ].join("\n"),
    );
    const twoResult = await resolveCodeNavHover(two, HOVER_REQUEST, "/repo", []);
    expect(twoResult.alternateDefinition).toEqual({
      filePath: "src/legacy.js",
      line: 31,
      column: 9,
    });
    expect(twoResult.definition!.otherCandidateCount).toBe(1);

    resetRgCache();
    const three = stubRuntime(
      [
        rgMatch("./src/pay.js", 2, "function charge(a) {", 9),
        rgMatch("./src/legacy.js", 31, "function charge(a) {", 9),
        rgMatch("./src/old.js", 7, "function charge(a) {", 9),
      ].join("\n"),
    );
    const threeResult = await resolveCodeNavHover(three, HOVER_REQUEST, "/repo", []);
    expect(threeResult.definition).not.toBeNull();
    expect(threeResult.alternateDefinition).toBeNull();
    expect(threeResult.definition!.otherCandidateCount).toBe(2);
  });

  test("references are sampled at five while the count stays honest", async () => {
    resetRgCache();
    const refs = Array.from({ length: 8 }, (_, i) =>
      rgMatch(`./src/f${i}.js`, i + 1, "  charge(total);", 2),
    );
    const runtime = stubRuntime(refs.join("\n"));

    const result = await resolveCodeNavHover(runtime, HOVER_REQUEST, "/repo", []);

    expect(result.definition).toBeNull();
    expect(result.references).toHaveLength(5);
    expect(result.referenceCount).toBe(8);
  });

  test("an unavailable backend answers empty rather than failing", async () => {
    resetRgCache();
    const runtime: CodeNavRuntime = {
      async runCommand() {
        return { stdout: "", stderr: "not found", exitCode: 1 };
      },
    };

    const result = await resolveCodeNavHover(runtime, HOVER_REQUEST, "/repo", []);

    expect(result.backend).toBe("unavailable");
    expect(result.source).toBe("search");
    expect(result.definition).toBeNull();
    expect(result.references).toEqual([]);
    expect(result.referenceCount).toBe(0);
    resetRgCache();
  });
});

// ---------------------------------------------------------------------------
// Directory exclusions (#1558)
// ---------------------------------------------------------------------------

describe("buildRgArgs directory exclusions (#1558)", () => {
  test("always-ignored names are excluded at any depth (unanchored glob)", () => {
    const args = buildRgArgs("x");
    expect(args).toContain("!node_modules");
    expect(args).not.toContain("!/node_modules");
  });

  test("ambiguous names are excluded only at the search root (anchored glob)", () => {
    const args = buildRgArgs("x");
    for (const dir of ["vendor", "target", "build", "dist", "coverage"]) {
      expect(args).toContain(`!/${dir}`);
      expect(args).not.toContain(`!${dir}`);
    }
  });

  // The anchored glob only ever prunes the SEARCH ROOT, so an origin in a
  // first-party `…/vendor/app/` package needs nothing lifted — and lifting it
  // handed that request the real root `vendor/` tree back (#1559 follow-up).
  test("a deep same-named package does not lift the root-only exclusion", () => {
    const args = buildRgArgs(
      "fetchContent",
      "java",
      "src/main/java/com/example/vendor/app/ExampleService.java",
    );
    expect(args).toContain("!/vendor");
    expect(args).toContain("!node_modules");
    expect(args).toContain("!/target");
  });

  test("an origin that really lives under the root directory lifts it", () => {
    const args = buildRgArgs("fetchContent", "java", "vendor/third_party/Vendored.java");
    expect(args).not.toContain("!/vendor");
    // Only that one name: the other root-only exclusions stand.
    expect(args).toContain("!/target");
    expect(args).toContain("!node_modules");
  });

  test("the origin-file rule also lifts an always-ignored segment", () => {
    const args = buildRgArgs("x", undefined, "packages/node_modules/dep/index.js");
    expect(args).not.toContain("!node_modules");
  });
});

// ---------------------------------------------------------------------------
// Real-ripgrep exclusion behavior (#1558)
// ---------------------------------------------------------------------------

const RG_PATH = Bun.which("rg");
const describeRg = RG_PATH ? describe : describe.skip;

describeRg("resolveCodeNav against real ripgrep (#1558)", () => {
  const realRuntime: CodeNavRuntime = {
    async runCommand(command, args, options) {
      const proc = Bun.spawn([command, ...args], {
        cwd: options?.cwd,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { stdout, stderr, exitCode: await proc.exited };
    },
  };

  let root = "";

  const javaSource = (className: string) =>
    [
      `public class ${className} {`,
      `    public String fetchContent() { return "example"; }`,
      "}",
      "",
    ].join("\n");

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "plannotator-code-nav-"));
    // First-party Java package whose path contains a `vendor` segment.
    await Bun.write(
      `${root}/src/main/java/com/example/vendor/app/ExampleService.java`,
      javaSource("ExampleService"),
    );
    // Genuine third-party tree at the repo root.
    await Bun.write(
      `${root}/vendor/third_party/Vendored.java`,
      javaSource("Vendored"),
    );
    // Dependency output nested below the root.
    await Bun.write(
      `${root}/src/app/node_modules/dep/Dep.java`,
      javaSource("Dep"),
    );
    // A neutral first-party file, the third of the QA repro's three.
    await Bun.write(`${root}/src/other/Other.java`, javaSource("Other"));
  });

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  const resolve = (filePath: string) => {
    resetRgCache();
    return resolveCodeNav(
      realRuntime,
      {
        symbol: "fetchContent",
        filePath,
        line: 1,
        charStart: 0,
        side: "new",
        language: "java",
      },
      root,
      [],
    );
  };

  const paths = (result: Awaited<ReturnType<typeof resolve>>) =>
    [...result.definitions, ...result.references].map((l) => l.filePath);

  test("finds a symbol in a Java package containing a `vendor` segment", async () => {
    const found = paths(await resolve("src/main/java/com/example/Caller.java"));
    expect(
      found.some((p) => p.includes("com/example/vendor/app/ExampleService.java")),
    ).toBe(true);
  });

  test("a root-level vendor/ directory is still excluded", async () => {
    const found = paths(await resolve("src/main/java/com/example/Caller.java"));
    expect(found.some((p) => p.includes("vendor/third_party/"))).toBe(false);
  });

  test("node_modules is excluded at any depth", async () => {
    const found = paths(await resolve("src/main/java/com/example/Caller.java"));
    expect(found.some((p) => p.includes("node_modules"))).toBe(false);
  });

  test("a request from inside an excluded segment can find its own siblings", async () => {
    const found = paths(await resolve("src/app/node_modules/dep/Caller.java"));
    expect(found.some((p) => p.includes("node_modules/dep/Dep.java"))).toBe(true);
  });

  // The QA repro (#1559 follow-up): three files define the same symbol — a
  // first-party package whose path contains `vendor`, the repo-root `vendor/`
  // tree, and a neutral file. From the package origin the ROOT match was
  // returned, because the origin-file rule lifted the anchored glob.
  test("a first-party `vendor` package does not un-exclude the root vendor tree", async () => {
    const found = paths(await resolve("src/main/java/com/example/vendor/app/ExampleService.java"));
    expect(found.some((p) => p.includes("com/example/vendor/app/ExampleService.java"))).toBe(true);
    expect(found.some((p) => p.includes("src/other/"))).toBe(true);
    expect(found.some((p) => p.includes("vendor/third_party/"))).toBe(false);
  });

  test("a file that really lives under root vendor/ still finds its own siblings", async () => {
    const found = paths(await resolve("vendor/third_party/Caller.java"));
    expect(found.some((p) => p.includes("vendor/third_party/Vendored.java"))).toBe(true);
    // The exemption is that directory only: node_modules stays excluded.
    expect(found.some((p) => p.includes("node_modules"))).toBe(false);
  });

  for (const [filePath, expected] of [
    ["src/late.ts", ["src/late.ts:61", "lib/other.ts:1", "lib/late.ts:61"]],
    ["src/none.ts", ["lib/other.ts:1", "lib/late.ts:61", "src/late.ts:61"]],
  ] as [string, string[]][]) {
    test(`60 uses come first in ${filePath}: every definition is found`, async () => {
      const uses = "chargeCard(1);\n".repeat(60);
      const declaration = "export function chargeCard(n: number) {}\n";
      await Bun.write(`${root}/src/late.ts`, uses + declaration);
      await Bun.write(`${root}/src/none.ts`, uses);
      await Bun.write(`${root}/lib/late.ts`, uses + declaration);
      await Bun.write(`${root}/lib/other.ts`, declaration);
      resetRgCache();
      const request = { symbol: "chargeCard", filePath, line: 1, charStart: 0, side: "new" as const, language: "typescript" };
      const result = await resolveCodeNav(realRuntime, request, root, []);
      // rg's order between files is not fixed; only the origin's own place is.
      const answer = result.definitions.map((l) => `${l.filePath}:${l.line}`);
      expect(answer.toSorted()).toEqual(expected.toSorted());
      if (filePath === "src/late.ts") expect(answer[0]).toBe("src/late.ts:61");
    });
  }
});

// ---------------------------------------------------------------------------
// A file that uses the symbol more often than the response holds
// ---------------------------------------------------------------------------

describe("resolveCodeNav from a file full of uses", () => {
  const row = (path: string, line: number, text: string) => rgMatch(path, line, text, 0);
  const uses = (n: number, path = "./src/pay.js") =>
    Array.from({ length: n }, (_, i) => row(path, i + 1, "charge(1);"));
  const defs = (n: number) =>
    Array.from({ length: n }, (_, i) => row(`./lib/d${i}.js`, 1, "export function charge() {"));
  const own = (line: number) => row("./src/pay.js", line, "function charge(n) {");

  type Second = { rows?: string[]; exitCode?: number };

  /** `second` answers the search of the cut-off files; without it, that search throws. */
  async function resolve(
    first: string[],
    second?: Second,
    options: { exitCode?: number; timeoutMs?: number; tookMs?: number; symbol?: string; language?: string; origin?: string; line?: number } = {},
  ) {
    resetRgCache();
    const calls: { args: string[]; timeoutMs?: number }[] = [];
    const runtime: CodeNavRuntime = {
      async runCommand(_command, args, runOptions) {
        if (args[0] === "--version") return { stdout: "rg 14", stderr: "", exitCode: 0 };
        calls.push({ args, timeoutMs: runOptions?.timeoutMs });
        if (calls.length === 1) {
          if (options.tookMs) await Bun.sleep(options.tookMs);
          return { stdout: first.join("\n"), stderr: "", exitCode: options.exitCode ?? 0 };
        }
        if (!second) throw new Error("second search failed");
        return { stdout: (second.rows ?? []).join("\n"), stderr: "", exitCode: second.exitCode ?? 0 };
      },
    };
    const request = {
      ...HOVER_REQUEST,
      filePath: options.origin ?? HOVER_REQUEST.filePath,
      line: options.line ?? HOVER_REQUEST.line,
      symbol: options.symbol ?? "charge",
      language: options.language ?? HOVER_REQUEST.language,
    };
    const result = await resolveCodeNav(
      runtime,
      request,
      "/repo",
      [],
      options.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs },
    );
    const places = (locations: CodeNavLocation[]) => locations.map((l) => `${l.filePath}:${l.line}`);
    return { calls, definitions: places(result.definitions), references: places(result.references) };
  }

  test("the one definition elsewhere is found", async () => {
    const { calls, definitions, references } = await resolve([...uses(50), ...defs(1)], { rows: uses(60).toReversed() });
    expect(definitions).toEqual(["lib/d0.js:1"]);
    // The references are the first search's.
    expect(references).toEqual(Array.from({ length: 49 }, (_, i) => `src/pay.js:${i + 1}`));
    expect(calls).toHaveLength(2);
    expect(calls[1].args[calls[1].args.indexOf("--max-count") + 1]).toBe("500");
    expect(calls[1].args).toContain("--word-regexp");
    expect(calls[1].args.slice(-3)).toEqual(["--", "charge", "./src/pay.js"]);
  });

  // One use fewer, a definition within the limit, or none cut off: today's answer, from one search.
  test("under rg's per-file limit nothing changes", async () => {
    const { calls, definitions } = await resolve([...uses(49), ...defs(2)]);
    expect(calls).toHaveLength(1);
    expect(definitions).toEqual(["lib/d0.js:1"]);
  });

  test("a definition of its own within the limit changes nothing", async () => {
    const { calls, definitions } = await resolve([...uses(49), own(50), ...defs(1)]);
    expect(calls).toHaveLength(1);
    expect(definitions).toEqual(["src/pay.js:50"]);
  });

  test("another file at the limit changes nothing by itself", async () => {
    const { calls } = await resolve([...uses(1), ...uses(50, "./lib/busy.js"), ...defs(1)]);
    expect(calls).toHaveLength(1);
  });

  test("a definition of its own below the limit is found, next to the one elsewhere", async () => {
    const { definitions } = await resolve([...uses(50), ...defs(1)], { rows: [...uses(60), own(900)] });
    expect(definitions).toEqual(["src/pay.js:900", "lib/d0.js:1"]);
  });

  test("a definition below the limit of another file is found too", async () => {
    const busy = uses(50, "./lib/busy.js");
    const declared = row("./lib/busy.js", 51, "export function charge(n) {");
    const { calls, definitions } = await resolve([...uses(50), ...busy, ...defs(1)], {
      rows: [...uses(60), ...busy, declared],
    });
    expect(calls[1].args.slice(-2)).toEqual(["./src/pay.js", "./lib/busy.js"]);
    expect(definitions).toEqual(["lib/busy.js:51", "lib/d0.js:1"]);
  });

  test("a file at the limit with a definition in sight is not searched again", async () => {
    const busy = [...uses(49, "./lib/busy.js"), row("./lib/busy.js", 50, "function charge() {")];
    const { calls } = await resolve([...uses(50), ...busy], { rows: uses(60) });
    expect(calls[1].args.slice(-2)).toEqual(["charge", "./src/pay.js"]);
  });

  test("a line that is not valid UTF-8 in the second search still finds the definition", async () => {
    const bytes = JSON.stringify({
      type: "match",
      data: { path: { text: "./src/pay.js" }, lines: { bytes: "6Q==" }, line_number: 1, submatches: [] },
    });
    const { definitions } = await resolve([...uses(50), ...defs(1)], { rows: [bytes, ...uses(60), own(900)] });
    expect(definitions).toEqual(["src/pay.js:900", "lib/d0.js:1"]);
  });

  for (const [label, second] of [
    ["fails", undefined],
    ["is killed", { rows: uses(60), exitCode: 143 }],
    ["has as many rows as we parse", { rows: [...uses(499), own(900)] }],
  ] as [string, Second | undefined][]) {
    test(`when the second search ${label}, nothing changes`, async () => {
      const { calls, definitions } = await resolve([...uses(50), ...defs(2)], second);
      expect(calls).toHaveLength(2);
      expect(definitions).toEqual([]);
    });
  }

  test("one row short of that, the second search counts", async () => {
    const { definitions } = await resolve([...uses(50), ...defs(1)], { rows: [...uses(498), own(900)] });
    expect(definitions).toEqual(["src/pay.js:900", "lib/d0.js:1"]);
  });

  test("a first search that was killed changes nothing", async () => {
    const { calls, definitions } = await resolve([...uses(50), ...defs(2)], { rows: uses(60) }, { exitCode: 143 });
    expect(calls).toHaveLength(1);
    expect(definitions).toEqual([]);
  });

  // Rows under an excluded directory are dropped later, and still count as matches seen.
  const excluded = (n: number) => Array.from({ length: n }, (_, i) => row(`./dist/f${i}.js`, 1, "charge(2);"));
  for (const [total, found] of [[499, ["lib/d0.js:1"]], [500, []]] as [number, string[]][]) {
    test(`${total} matches in the first search: ${found.length} definition`, async () => {
      const rows = [...uses(50), ...defs(1), ...excluded(total - 51)];
      const { definitions } = await resolve(rows, { rows: uses(60) });
      expect(definitions).toEqual(found);
    });
  }

  // [where the definition is, its line, the file that asks, found]
  for (const [path, text, origin, found] of [
    ["./lib/a.test.js", "export function charge() {", "src/pay.js", false],
    ["./lib/a.test.js", "export function charge() {", "src/pay.test.js", false],
    ["./test/helpers.js", "export function charge() {", "src/pay.test.js", true],
    ["./lib/a.js", "  const charge = make();", "src/pay.js", false],
    ["./lib/a.js", "\tlet charge = make();", "src/pay.js", false],
    ["./lib/a.js", "const charge = make();", "src/pay.js", true],
    ["./lib/a.js", "  export const charge = make();", "src/pay.js", true],
    ["./lib/a.js", "  function charge() {", "src/pay.js", true],
    ["./lib/a.test.js", "  const charge = make();", "src/pay.test.js", false],
    ["./src/pay.js", "  const charge = make();", "src/pay.js", false],
    ["./src/pay.js", "function charge() {", "src/pay.js", true],
    ["./lib/a.js", "  exported; const charge = make();", "src/pay.js", false],
    ["./lib/a.js", "// see function charge in pay.js", "src/pay.js", false],
    ["./lib/a.js", "  /* function charge */", "src/pay.js", false],
    ["./lib/a.js", " * The function charge takes money", "src/pay.js", false],
    ["./lib/a.py", "# the class charge belongs to", "src/pay.js", false],
    ["./src/pay.js", "// see function charge below", "src/pay.js", false],
    ["./lib/a.rs", "#[derive(Debug)] pub struct charge;", "src/pay.js", true],
    ["./lib/a.js", "export function charge() {} // ours", "src/pay.js", true],
  ] as [string, string, string, boolean][]) {
    test(`${JSON.stringify(text)} in ${path}, asked from ${origin}: ${found ? "found" : "not offered"}`, async () => {
      const rows = uses(50, `./${origin}`);
      const declared = row(path, 900, text);
      const here = path === `./${origin}`;
      const alone = await resolve(here ? rows : [...rows, declared], { rows: here ? [...rows, declared] : rows }, { origin });
      expect(alone.definitions).toEqual(found ? [`${path.slice(2)}:900`] : []);

      // Next to one that can be meant it is listed, so neither passes for the only one.
      const both = await resolve(
        [...rows, ...(here ? [] : [declared]), ...defs(1)],
        { rows: here ? [...rows, declared] : rows },
        { origin },
      );
      expect(both.definitions.toSorted()).toEqual(["lib/d0.js:1", `${path.slice(2)}:900`].toSorted());
    });
  }

  test("a local further up the same file can be the one meant", async () => {
    const rows = uses(50);
    const local = row("./src/pay.js", 900, "  const charge = make();");
    const above = await resolve(rows, { rows: [...rows, local] }, { line: 950 });
    expect(above.definitions).toEqual(["src/pay.js:900"]);
  });

  test("the second search gets only the time the first left", async () => {
    const { calls } = await resolve([...uses(50), ...defs(1)], { rows: uses(60) }, { timeoutMs: 2000, tookMs: 200 });
    expect(calls[0].timeoutMs).toBe(2000);
    expect(calls[1].timeoutMs).toBeGreaterThan(0);
    expect(calls[1].timeoutMs).toBeLessThanOrEqual(1900);
  });

  test("no time at all is not the same as no limit", async () => {
    const { calls } = await resolve([...uses(50), ...defs(1)], { rows: uses(60) }, { timeoutMs: 0 });
    expect(calls).toHaveLength(1);
  });

  test("which lines are locals depends on the language", async () => {
    const go = [...uses(50), row("./lib/a.go", 1, "\tvar charge int")];
    expect((await resolve(go, { rows: uses(60) }, { language: "go" })).definitions).toEqual([]);
  });

  test("no second search once the first has used up the time", async () => {
    const { calls, definitions } = await resolve([...uses(50), ...defs(1)], { rows: uses(60) }, { timeoutMs: 10, tookMs: 60 });
    expect(calls).toHaveLength(1);
    expect(definitions).toEqual([]);
  });

  test("the second search escapes the symbol and reads the language", async () => {
    const go = (line: number, text: string) => row("./src/pay.js", line, text);
    const { calls, definitions } = await resolve(
      Array.from({ length: 50 }, (_, i) => go(i + 1, "p.Charge(1)")),
      { rows: [go(900, "func (p *Pay) Charge(n int) {")] },
      { symbol: "Charge", language: "go" },
    );
    expect(definitions).toEqual(["src/pay.js:900"]);
    expect(calls[1].args).toContain("Charge");
    const dollar = await resolve(Array.from({ length: 50 }, (_, i) => go(i + 1, "$el(1)")), { rows: [] }, { symbol: "$el" });
    expect(dollar.calls[1].args).toContain("\\$el");
  });
});

// ---------------------------------------------------------------------------
// Origin-file exemption is per directory INSTANCE (#1559 follow-up)
// ---------------------------------------------------------------------------

/**
 * The exemption exists so a symbol in a changed file finds its own siblings
 * even under a directory whose NAME looks like tool output. Lifting the glob
 * lifted it tree-wide, so a request from a first-party `…/vendor/app/` package
 * also returned the repo-root `vendor/` third-party tree. The rule is now: a
 * match under an excluded directory is kept only when that same directory is
 * an ancestor of the origin file.
 */
describe("isCodeNavPathAllowed", () => {
  const DEEP_ORIGIN = "src/main/java/com/example/vendor/app/Widget.java";

  test("the root-level excluded tree stays excluded for a deep same-named package", () => {
    expect(isCodeNavPathAllowed("vendor/RootVendorFile.java", DEEP_ORIGIN)).toBe(false);
    // …while the origin's own package is untouched (it was never pruned).
    expect(isCodeNavPathAllowed("src/main/java/com/example/vendor/app/Other.java", DEEP_ORIGIN)).toBe(true);
    expect(isCodeNavPathAllowed("src/other/Other.java", DEEP_ORIGIN)).toBe(true);
  });

  test("a file that really lives under the root directory keeps its siblings", () => {
    const origin = "vendor/RootVendorFile.java";
    expect(isCodeNavPathAllowed("vendor/Sibling.java", origin)).toBe(true);
    expect(isCodeNavPathAllowed("vendor/nested/Deep.java", origin)).toBe(true);
    // A DIFFERENT excluded root is still excluded for it.
    expect(isCodeNavPathAllowed("dist/Built.java", origin)).toBe(false);
  });

  test("always-ignored names are per instance too", () => {
    const origin = "packages/app/node_modules/dep/index.js";
    expect(isCodeNavPathAllowed("packages/app/node_modules/dep/other.js", origin)).toBe(true);
    expect(isCodeNavPathAllowed("packages/lib/node_modules/dep/index.js", origin)).toBe(false);
    expect(isCodeNavPathAllowed("node_modules/dep/index.js", origin)).toBe(false);
  });

  test("with no origin, and for ordinary paths, the plain rules apply", () => {
    expect(isCodeNavPathAllowed("vendor/x.java")).toBe(false);
    expect(isCodeNavPathAllowed("src/x.java")).toBe(true);
    // A nested `vendor/` is not root-level, so the anchored rule leaves it.
    expect(isCodeNavPathAllowed("src/vendor/x.java")).toBe(true);
    // A FILE named like an excluded directory is a file, not a directory.
    expect(isCodeNavPathAllowed("src/vendor")).toBe(true);
    expect(isCodeNavPathAllowed("./vendor/x.java")).toBe(false);
    expect(isCodeNavPathAllowed("vendor\\x.java")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// External resolver (PLANNOTATOR_CODE_NAV_URL)
// ---------------------------------------------------------------------------

describe("external resolver", () => {
  const PY_REQUEST = {
    symbol: "read_bars",
    filePath: "src/sources/binance.py",
    line: 81,
    charStart: 24,
    side: "new" as const,
    language: "python",
  };
  const DEFINITION: CodeNavLocation = {
    kind: "definition",
    confidence: "likely",
    filePath: "src/sources/binance.py",
    line: 167,
    column: 9,
    snippet: "    def read_bars(self, inst, ds, raw_dir):",
  };
  const SEARCH_STDOUT = [
    rgMatch("./src/sources/base.py", 42, "    def read_bars(self, inst, ds, raw_dir):", 8),
    rgMatch("./src/sources/binance.py", 167, "    def read_bars(self, inst, ds, raw_dir):", 8),
  ].join("\n");

  /** A resolver on a random local port; restores the env var and stops the server afterwards. */
  async function withResolver(
    handler: (req: Request) => Response | Promise<Response>,
    run: (calls: unknown[], warnings: string[]) => Promise<void>,
  ): Promise<void> {
    const warnings: string[] = [];
    const warn = spyOn(console, "warn").mockImplementation((msg: string) => {
      warnings.push(msg);
    });
    const calls: unknown[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        calls.push(await req.json());
        return handler(req);
      },
    });
    const saved = process.env.PLANNOTATOR_CODE_NAV_URL;
    process.env.PLANNOTATOR_CODE_NAV_URL = `http://127.0.0.1:${server.port}/resolve`;
    try {
      resetRgCache();
      await run(calls, warnings);
    } finally {
      if (saved === undefined) delete process.env.PLANNOTATOR_CODE_NAV_URL;
      else process.env.PLANNOTATOR_CODE_NAV_URL = saved;
      server.stop(true);
      warn.mockRestore();
    }
  }

  function countingRuntime(): CodeNavRuntime & { searches: number } {
    const runtime = stubRuntime(SEARCH_STDOUT) as CodeNavRuntime & { searches: number };
    runtime.searches = 0;
    const run = runtime.runCommand;
    runtime.runCommand = async (command, args, options) => {
      if (args[0] !== "--version") runtime.searches++;
      return run(command, args, options);
    };
    return runtime;
  }

  test("a valid answer is used as is, and the search does not run", async () => {
    await withResolver(
      () => Response.json({ backend: "external", complete: true, definitions: [DEFINITION], references: [] }),
      async (calls) => {
        const runtime = countingRuntime();
        const result = await resolveCodeNav(runtime, PY_REQUEST, "/repo", ["src/sources/binance.py"]);

        expect(result.backend).toBe("external");
        expect(result.definitions).toEqual([DEFINITION]);
        expect(runtime.searches).toBe(0);
        // The resolver needs the click position and where the checkout is.
        expect(calls).toEqual([{ ...PY_REQUEST, cwd: "/repo", changedFiles: ["src/sources/binance.py"] }]);
      },
    );
  });

  const BAD_ANSWERS: Array<[string, () => Response]> = [
    ["a non-OK status", () => new Response("boom", { status: 500 })],
    ["a body that is not JSON", () => new Response("<html>", { headers: { "content-type": "text/html" } })],
    ["backend unavailable", () => Response.json({ backend: "unavailable", definitions: [], references: [] })],
    ["definitions that are not a list", () => Response.json({ definitions: {}, references: [] })],
    ["an absolute path", () => Response.json({ definitions: [{ ...DEFINITION, filePath: "/etc/passwd" }], references: [] })],
    ["a path leaving the repo", () => Response.json({ definitions: [{ ...DEFINITION, filePath: "src/../../x.py" }], references: [] })],
    ["a path the hover could not read", () => Response.json({ definitions: [{ ...DEFINITION, filePath: "src/foo..bar.py" }], references: [] })],
    ["a path with a dot segment", () => Response.json({ definitions: [{ ...DEFINITION, filePath: "./src/x.py" }], references: [] })],
    ["an empty answer", () => Response.json({ definitions: [], references: [] })],
    ["only locations the search excludes", () => Response.json({ definitions: [{ ...DEFINITION, filePath: "node_modules/x/index.d.ts" }], references: [] })],
    ["a line that is not a positive integer", () => Response.json({ definitions: [{ ...DEFINITION, line: 0 }], references: [] })],
  ];
  for (const [name, answer] of BAD_ANSWERS) {
    test(`falls back to the search on ${name}`, async () => {
      await withResolver(answer, async (calls) => {
        const runtime = countingRuntime();
        const result = await resolveCodeNav(runtime, PY_REQUEST, "/repo", []);

        expect(calls).toHaveLength(1);
        expect(result.backend).toBe("search");
        expect(runtime.searches).toBe(1);
        expect(result.definitions.map((d) => d.filePath)).toContain("src/sources/base.py");
      });
    });
  }

  test("falls back to the search when the resolver is slower than its budget", async () => {
    await withResolver(
      async () => {
        await Bun.sleep(4000);
        return Response.json({ definitions: [DEFINITION], references: [] });
      },
      async () => {
        const runtime = countingRuntime();
        const started = Date.now();
        const result = await resolveCodeNav(runtime, PY_REQUEST, "/repo", []);

        expect(result.backend).toBe("search");
        expect(runtime.searches).toBe(1);
        // A hanging resolver must not hold Cmd+click for its whole timeout.
        expect(Date.now() - started).toBeLessThan(3000);
      },
    );
  }, 10_000);

  test("excluded directories are dropped from an otherwise valid answer", async () => {
    await withResolver(
      () => Response.json({
        definitions: [{ ...DEFINITION, filePath: "node_modules/x/index.d.ts" }, DEFINITION],
        references: [],
      }),
      async () => {
        const result = await resolveCodeNav(countingRuntime(), PY_REQUEST, "/repo", []);
        expect(result.backend).toBe("external");
        expect(result.definitions).toEqual([DEFINITION]);
      },
    );
  });

  test("only the known request fields reach the resolver", async () => {
    await withResolver(
      () => Response.json({ definitions: [DEFINITION], references: [] }),
      async (calls) => {
        const fromBrowser = { ...PY_REQUEST, debugToken: "secret" } as typeof PY_REQUEST;
        await resolveCodeNav(countingRuntime(), fromBrowser, "/repo", []);
        expect(calls[0]).not.toHaveProperty("debugToken");
      },
    );
  });

  test("a failing resolver says why, once per reason", async () => {
    await withResolver(
      () => new Response("gone", { status: 410 }),
      async (_calls, warnings) => {
        await resolveCodeNav(countingRuntime(), PY_REQUEST, "/repo", []);
        await resolveCodeNav(countingRuntime(), PY_REQUEST, "/repo", []);
        expect(warnings.filter((w) => w.includes("status 410"))).toHaveLength(1);
      },
    );
  });

  test("the fallback search keeps its whole budget", async () => {
    await withResolver(
      async () => {
        await Bun.sleep(4000);
        return Response.json({ definitions: [DEFINITION], references: [] });
      },
      async () => {
        const budgets: number[] = [];
        const runtime = countingRuntime();
        const run = runtime.runCommand;
        runtime.runCommand = async (command, args, options) => {
          if (args[0] !== "--version") budgets.push(options?.timeoutMs ?? -1);
          return run(command, args, options);
        };
        await resolveCodeNav(runtime, PY_REQUEST, "/repo", [], { timeoutMs: 3000 });
        expect(budgets[0]).toBe(3000);
      },
    );
  }, 10_000);

  test("falls back to the search when nothing listens at the URL", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const saved = process.env.PLANNOTATOR_CODE_NAV_URL;
    // Port 9 (discard) refuses on loopback.
    process.env.PLANNOTATOR_CODE_NAV_URL = "http://127.0.0.1:9/resolve";
    try {
      resetRgCache();
      const runtime = countingRuntime();
      const result = await resolveCodeNav(runtime, PY_REQUEST, "/repo", []);
      expect(result.backend).toBe("search");
      expect(runtime.searches).toBe(1);
    } finally {
      if (saved === undefined) delete process.env.PLANNOTATOR_CODE_NAV_URL;
      else process.env.PLANNOTATOR_CODE_NAV_URL = saved;
      warn.mockRestore();
    }
  });

  test("caps a long answer like the search does", async () => {
    const references = Array.from({ length: 80 }, (_, i) => ({
      ...DEFINITION,
      kind: "reference" as const,
      line: i + 1,
    }));
    await withResolver(
      () => Response.json({ definitions: [DEFINITION], references }),
      async () => {
        const result = await resolveCodeNav(countingRuntime(), PY_REQUEST, "/repo", []);
        expect(result.definitions).toHaveLength(1);
        expect(result.references).toHaveLength(49);
        expect(result.stats.capped).toBe(true);
      },
    );
  });

  test("the hover card shows the resolver's definition", async () => {
    const source = Array.from({ length: 170 }, () => "").map((_, i) =>
      i === 166 ? "    def read_bars(self, inst, ds, raw_dir):" : "",
    );
    await withResolver(
      () => Response.json({ definitions: [DEFINITION], references: [] }),
      async () => {
        const runtime = stubRuntime(SEARCH_STDOUT, { "src/sources/binance.py": source.join("\n") });
        const hover = await resolveCodeNavHover(runtime, PY_REQUEST, "/repo", []);

        expect(hover.backend).toBe("external");
        expect(hover.definition?.filePath).toBe("src/sources/binance.py");
        expect(hover.definition?.line).toBe(167);
        expect(hover.definition?.signature).toBe("def read_bars(self, inst, ds, raw_dir):");
      },
    );
  });
});
