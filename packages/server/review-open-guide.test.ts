/**
 * `plannotator review --guide <id>` on the Bun review server: a guide saved for
 * this review opens the reader's URL on it (`?guide=<id>`) while the server's
 * own URL, which the CLI registers, stays bare; an id that is not on this
 * review's shelf (unknown, a file name, another repository's guide) stops the
 * start with one line. Pi mirror: apps/pi-extension/server/review-open-guide.test.ts.
 *
 * The server runs with no gitContext/PR, so its shelf is the no-remote
 * fallback over process.cwd(); guides are seeded there.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveGuideRepoKeyFallback, saveGuide, type SavedGuideEnvelope } from "@plannotator/shared/guide-store";
import { ReviewGuideError } from "@plannotator/shared/review-guide-open";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startReviewServer } from "./review";

const ENV_KEYS = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_PORT", "PLANNOTATOR_REMOTE", "PLANNOTATOR_BROWSER"] as const;
const saved: Record<string, string | undefined> = {};
let dataDir = "";

const ENVELOPE: SavedGuideEnvelope = {
  version: 1,
  savedAt: 1000,
  label: "main",
  title: "Harbor dock limits",
  guide: { title: "Harbor dock limits", intent: "Cap the berth count.", sections: [{ title: "Limit", overview: "The cap.", diffs: [{ file: "src/berths.ts" }] }] },
  reviewed: [false],
};

beforeEach(() => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-review-open-guide-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_REMOTE = "0";
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  delete process.env.PLANNOTATOR_PORT;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key]!;
  }
  rmSync(dataDir, { recursive: true, force: true });
});

const start = (guide: string, extra: { onReady?: (url: string) => void; onCleanup?: () => void } = {}) =>
  startReviewServer({
    rawPatch: "",
    gitRef: "HEAD",
    origin: "claude-code",
    htmlContent: "<!doctype html><html><body>review</body></html>",
    guide,
    ...(extra.onReady ? { onReady: (url: string) => extra.onReady!(url) } : {}),
    ...(extra.onCleanup ? { onCleanup: extra.onCleanup } : {}),
  });

describe("Bun review --guide", () => {
  test("a guide saved for this review: the reader's URL opens on it, the server's URL stays bare", async () => {
    saveGuide(deriveGuideRepoKeyFallback(process.cwd()), "1000-harbor-dock-limits", ENVELOPE);
    let readerUrl = "";
    const server = await start("1000-harbor-dock-limits", { onReady: (url) => { readerUrl = url; } });
    try {
      expect(new URL(server.url).search).toBe("");
      expect(new URL(readerUrl).searchParams.get("guide")).toBe("1000-harbor-dock-limits");
      expect(new URL(readerUrl).origin).toBe(new URL(server.url).origin);
      // The page is served at the reader's URL, and the guide it names is there.
      expect((await fetch(readerUrl)).status).toBe(200);
      expect((await fetch(`${server.url}/api/guide/saved:1000-harbor-dock-limits`)).status).toBe(200);
    } finally {
      server.stop();
    }
  });

  test("an unknown id, a file name or another repository's guide stops the start with one line", async () => {
    saveGuide("github.com/acme/elsewhere", "1000-other-repo", ENVELOPE);
    for (const id of ["1000-no-such-guide", "guide.json", "./guide.json", "1000-other-repo"]) {
      let cleaned = false;
      let ready = false;
      const started = start(id, { onReady: () => { ready = true; }, onCleanup: () => { cleaned = true; } });
      const error = await started.then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ReviewGuideError);
      const message = (error as Error).message;
      expect(message).not.toContain("\n");
      expect(message).toContain(id);
      expect(message).toContain("plannotator guide list");
      expect(message).toContain("plannotator guide import");
      expect(ready).toBe(false);
      expect(cleaned).toBe(true);
    }
  });
});
