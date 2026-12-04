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
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveGuideRepoKeyFallback, saveGuide, type SavedGuideEnvelope } from "@plannotator/shared/guide-store";
import { ReviewGuideError } from "@plannotator/shared/review-guide-open";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { runGuideCli } from "./guide/guide-cli";
import { startReviewServer } from "./review";
import { prepareLocalReviewDiff } from "./vcs";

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

// What regresses: `plannotator guide import` prints `plannotator review --guide
// <id>`, and that review refuses the id in the same repository because its
// check looked on another shelf than the running review lists (a repository
// with an origin remote is keyed by the remote, not by its folder).
describe("Bun review --guide in a git repository", () => {
  const GIT_ENV_KEYS = ["GIT_ALLOW_PROTOCOL", "GIT_SSH_COMMAND", "GIT_TERMINAL_PROMPT"] as const;
  const savedGitEnv: Record<string, string | undefined> = {};
  let repoDir = "";
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });

  beforeEach(() => {
    // Nothing here may reach a remote: only local paths are an allowed transport.
    for (const key of GIT_ENV_KEYS) savedGitEnv[key] = process.env[key];
    process.env.GIT_ALLOW_PROTOCOL = "file";
    process.env.GIT_SSH_COMMAND = "/usr/bin/false";
    process.env.GIT_TERMINAL_PROMPT = "0";
    repoDir = mkdtempSync(join(tmpdir(), "plannotator-review-open-guide-repo-"));
  });

  afterEach(() => {
    for (const key of GIT_ENV_KEYS) {
      if (savedGitEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedGitEnv[key]!;
    }
    rmSync(repoDir, { recursive: true, force: true });
  });

  const initRepo = (remote?: string) => {
    git("init", "-q", "-b", "main");
    writeFileSync(join(repoDir, "berths.ts"), "export const MAX = 4;\n");
    git("add", "berths.ts");
    git("-c", "user.email=charlie@example.test", "-c", "user.name=Charlie Dunn", "commit", "-q", "-m", "init");
    if (remote) git("remote", "add", "origin", remote);
    writeFileSync(join(repoDir, "berths.ts"), "export const MAX = 6;\n");
  };

  /** Save a guide the way `plannotator guide import` does; returns its id. */
  const importGuide = async () => {
    writeFileSync(join(repoDir, "guide.json"), JSON.stringify({
      title: "Harbor dock limits",
      intent: "Raise the berth cap.",
      sections: [{ title: "Limit", overview: "The cap.", diffs: [{ file: "berths.ts", summary: "Raises the cap." }] }],
      review: { gitRef: "HEAD" },
    }));
    writeFileSync(join(repoDir, "guide.patch"), git("diff"));
    const res = await runGuideCli(["import", "--guide", "guide.json", "--patch", "guide.patch"], {}, repoDir);
    expect(res.code).toBe(0);
    return res.stdout!.trim();
  };

  /** Start the review as `plannotator review` does in the repository. */
  const startInRepo = async (guide: string, onCleanup?: () => void) => {
    const prepared = await prepareLocalReviewDiff({ cwd: repoDir });
    return startReviewServer({
      rawPatch: prepared.rawPatch,
      gitRef: prepared.gitRef,
      diffType: prepared.diffType,
      gitContext: prepared.gitContext,
      origin: "claude-code",
      htmlContent: "<!doctype html><html><body>review</body></html>",
      gitRemoteCheck: false,
      guide,
      ...(onCleanup ? { onCleanup } : {}),
    });
  };

  for (const [name, remote] of [
    ["with an origin remote", "git@example.invalid:acme/harbor.git"],
    ["with no remote", undefined],
  ] as const) {
    test(`${name}: the id guide import printed opens the review, and the review lists that guide`, async () => {
      initRepo(remote);
      const id = await importGuide();
      const server = await startInRepo(id);
      try {
        const rows = (await (await fetch(`${server.url}/api/guides`)).json()) as Array<{ id: string }>;
        expect(rows.map((row) => row.id)).toContain(id);
        expect((await fetch(`${server.url}/api/guide/saved:${id}`)).status).toBe(200);
      } finally {
        server.stop();
      }
    });
  }

  test("with an origin remote: a wrong id still stops the start with one line", async () => {
    initRepo("git@example.invalid:acme/harbor.git");
    await importGuide();
    let cleaned = false;
    const error = await startInRepo("1000-no-such-guide", () => { cleaned = true; }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(ReviewGuideError);
    expect((error as Error).message).not.toContain("\n");
    expect((error as Error).message).toContain("1000-no-such-guide");
    expect(cleaned).toBe(true);
  });
});
