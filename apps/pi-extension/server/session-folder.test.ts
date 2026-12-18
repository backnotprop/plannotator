/**
 * #2438: a Pi session can work in a folder other than the one Pi was started
 * in. Pi hands that folder to the plan and annotate servers as `agentCwd`
 * (`ctx.cwd`), and everything that resolves a relative path must use it.
 *
 * What regresses if this fails: the Files tab opens on the folder Pi was
 * launched in (`projectRoot` on /api/plan), a relative link in the plan
 * (`notes.md`) answers "not found", code-path links stop linkifying
 * (/api/doc/exists) and a relative image does not load.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startAnnotateServer } from "./serverAnnotate.ts";
import { startPlanReviewServer } from "./serverPlan.ts";

const MINIMAL_HTML = "<html><body>Plannotator</body></html>";
const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_AI", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_FEEDBACK_HISTORY"] as const;
const saved: Record<string, string | undefined> = {};
const tempDirs: string[] = [];
let sessionDir: string;
let elsewhereDir: string;

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  const world = mkdtempSync(join(tmpdir(), "plannotator-pi-session-folder-"));
  tempDirs.push(world);
  process.env.PLANNOTATOR_DATA_DIR = join(world, "data");
  process.env.PLANNOTATOR_AI = "disabled";
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_FEEDBACK_HISTORY = "0";
  delete process.env.PLANNOTATOR_PORT;

  sessionDir = join(world, "session");
  mkdirSync(join(sessionDir, "src"), { recursive: true });
  writeFileSync(join(sessionDir, "notes.md"), "# Session notes\n\nfrom the session folder\n");
  writeFileSync(join(sessionDir, "src", "thing.ts"), "export const thing = 1;\n");
  writeFileSync(join(sessionDir, "diagram.png"), "not really a png");
  elsewhereDir = join(world, "elsewhere");
  mkdirSync(elsewhereDir, { recursive: true });
  writeFileSync(join(elsewhereDir, "doc.md"), "# Doc\n\nSee [notes](notes.md).\n");
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key]!;
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function expectSessionFolderUsed(baseUrl: string): Promise<void> {
  expect(process.cwd()).not.toBe(sessionDir);

  const payload = (await (await fetch(`${baseUrl}/api/plan`)).json()) as { projectRoot?: string };
  expect(payload.projectRoot).toBe(sessionDir);

  const listing = await fetch(`${baseUrl}/api/reference/files?dirPath=${encodeURIComponent(payload.projectRoot!)}`);
  expect(listing.status).toBe(200);
  expect(JSON.stringify(await listing.json())).toContain("notes.md");

  const doc = await fetch(`${baseUrl}/api/doc?path=${encodeURIComponent("notes.md")}`);
  expect(doc.status).toBe(200);
  expect(((await doc.json()) as { markdown?: string }).markdown).toContain("from the session folder");

  const exists = await fetch(`${baseUrl}/api/doc/exists`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ paths: ["src/thing.ts"] }),
  });
  const results = ((await exists.json()) as { results: Record<string, { status: string }> }).results;
  expect(results["src/thing.ts"]?.status).toBe("found");

  const image = await fetch(`${baseUrl}/api/image?path=${encodeURIComponent("diagram.png")}`);
  expect(image.status).toBe(200);
}

describe("Pi servers resolve against the session's folder (#2438)", () => {
  test("plan review", async () => {
    const server = await startPlanReviewServer({
      plan: `# Plan ${Math.random().toString(36).slice(2, 10)}\n\nRead [notes](notes.md).\n`,
      htmlContent: MINIMAL_HTML,
      origin: "pi",
      agentCwd: sessionDir,
    });
    try {
      await expectSessionFolderUsed(server.url);
    } finally {
      await server.stop();
    }
  });

  test("annotate a file outside the session's folder", async () => {
    const server = await startAnnotateServer({
      markdown: "# Doc\n\nSee [notes](notes.md).\n",
      filePath: join(elsewhereDir, "doc.md"),
      htmlContent: MINIMAL_HTML,
      origin: "pi",
      agentCwd: sessionDir,
    });
    try {
      await expectSessionFolderUsed(server.url);
    } finally {
      server.stop();
    }
  });
});
