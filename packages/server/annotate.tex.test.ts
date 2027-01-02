/**
 * Annotate server: LaTeX sources (.tex/.sty/.bib).
 *
 * The CLI accepts a LaTeX file (it used to answer "File type not supported:
 * .tex"). A `.tex` document is served as `renderAs: "latex"` with the file's RAW
 * text, so the editor typesets it with the LaTeX reader; the support files
 * `.sty` and `.bib` are served as `renderAs: "code"`, one highlighted code block
 * with line comments. Pi mirrors this in
 * apps/pi-extension/server/serverAnnotate-tex.test.ts.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAnnotateServer } from "./annotate";
import { resolveAnnotateTarget } from "../../apps/hook/server/annotate-resolution";
import { NO_BROWSER } from "../../tests/helpers/no-browser";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const TEX = "---\n% a comment\n\\title{Paper}\n\\begin{document}\n# not a heading\n$E = mc^2$\n\\end{document}\n";

const ENV_KEYS = ["PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_ANNOTATE_HISTORY", "PLANNOTATOR_BROWSER"] as const;
let dir: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pn-tex-"));
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  delete process.env.PLANNOTATOR_PORT;
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_DATA_DIR = join(dir, ".data");
  process.env.PLANNOTATOR_ANNOTATE_HISTORY = "0";
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("CLI target resolution", () => {
  test("accepts paper/main.tex and reads its raw text", async () => {
    mkdirSync(join(dir, "paper"));
    writeFileSync(join(dir, "paper", "main.tex"), TEX);
    const result = await resolveAnnotateTarget({
      rawFilePath: "paper/main.tex", projectRoot: dir, noJina: true, renderMarkdown: false, log: () => {},
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.markdown).toBe(TEX);
  });
});

describe("/api/plan", () => {
  test("a .tex file is served as latex with its raw text", async () => {
    const file = join(dir, "main.tex");
    writeFileSync(file, TEX);
    const server = await startAnnotateServer({ markdown: TEX, filePath: file, htmlContent: MINIMAL_HTML });
    try {
      const json = (await (await fetch(`${server.url}/api/plan`)).json()) as { plan: string; renderAs?: string };
      expect(json.renderAs).toBe("latex");
      expect(json.plan).toBe(TEX);
    } finally {
      server.stop();
    }
  });
});

describe("/api/doc", () => {
  test("serves a .bib file in a folder as code with its raw text", async () => {
    const file = join(dir, "refs.bib");
    const bib = "@article{dunn2026, title={Indexing}}\n";
    writeFileSync(file, bib);
    const server = await startAnnotateServer({
      markdown: "",
      filePath: dir,
      folderPath: dir,
      mode: "annotate-folder",
      htmlContent: MINIMAL_HTML,
    });
    try {
      const res = await fetch(`${server.url}/api/doc?path=${encodeURIComponent(file)}`);
      const json = (await res.json()) as { renderAs?: string; markdown?: string };
      expect(res.status).toBe(200);
      expect(json.renderAs).toBe("code");
      expect(json.markdown).toBe(bib);
    } finally {
      server.stop();
    }
  });
});
