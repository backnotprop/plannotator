/**
 * The repositories and review sessions the review scripts run on, all in a
 * scratch folder. `medium` and `large` are this repository's own history replayed as one
 * uncommitted change: the checkout is `head`, HEAD is `base`. They need both
 * commits in the local clone (a full clone of main has them).
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_REVIEW_FILE_CONTENT_BYTES } from "../../packages/shared/review-core";
import { NO_BROWSER } from "../../tests/helpers/no-browser";

export const repoRoot = resolve(import.meta.dir, "../..");

const HEAD = "0aedca8afe";
export const SIZES = {
  /** 147 changed files, about 2,500 lines. */
  medium: { base: "cbc8437de8", head: HEAD },
  /** 517 changed files, about 10,700 lines. */
  large: { base: "23ae46dcc3", head: HEAD },
} as const;
export type Size = keyof typeof SIZES;

export function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} in ${cwd}: ${run.stderr.toString().trim()}`);
  return run.stdout.toString();
}

export function scratch(name: string): { dir: string; remove: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `review-perf-${name}-`)));
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A clone whose working tree is `head` with HEAD, `main` and origin/main at `base`. */
export function replayedChange(dir: string, size: Size): string {
  const { base, head } = SIZES[size];
  const cwd = join(dir, size);
  const baseSha = git(repoRoot, "rev-parse", "--verify", `${base}^{commit}`).trim();
  const headSha = git(repoRoot, "rev-parse", "--verify", `${head}^{commit}`).trim();
  git(repoRoot, "clone", "-q", "--shared", "--no-checkout", repoRoot, cwd);
  git(cwd, "checkout", "-q", "--detach", headSha);
  git(cwd, "checkout", "-q", "-B", "main");
  git(cwd, "reset", "-q", baseSha);
  git(cwd, "update-ref", "refs/remotes/origin/main", baseSha);
  git(cwd, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  return cwd;
}

/** One small repository with every kind of change git reports differently. */
export function awkwardChange(dir: string): string {
  const cwd = join(dir, "awkward");
  const write = (path: string, text: string) => writeFileSync(join(cwd, path), text);
  const lines = (word: string) => Array.from({ length: 60 }, (_, n) => `${word} line ${n}\n`).join("");
  const oversized = MAX_REVIEW_FILE_CONTENT_BYTES + 1;
  mkdirSync(join(cwd, "src"), { recursive: true });
  git(cwd, "init", "-q", "-b", "main");
  git(cwd, "config", "user.name", "Bench");
  git(cwd, "config", "user.email", "bench@example.com");
  for (const name of ["edited", "staged", "both", "renamed", "deleted", "uncached", "spaces", "touched", "mode", "naïve"]) {
    write(`src/${name}.ts`, lines(name));
  }
  write("large.txt", "a".repeat(oversized));
  symlinkSync("src/edited.ts", join(cwd, "link"));
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", "start");
  git(cwd, "checkout", "-q", "-b", "work");
  write("src/committed.ts", lines("committed"));
  git(cwd, "add", ".");
  git(cwd, "commit", "-q", "-m", "work");

  const edited = (word: string) => lines(word).replace("line 30", "line thirty");
  write("src/edited.ts", edited("edited"));
  write("src/staged.ts", edited("staged"));
  write("src/both.ts", edited("both"));
  git(cwd, "add", "src/staged.ts", "src/both.ts");
  write("src/both.ts", edited("both").replace("line 50", "line fifty"));
  git(cwd, "mv", "src/renamed.ts", "src/moved.ts");
  write("src/moved.ts", edited("renamed"));
  rmSync(join(cwd, "src/deleted.ts"));
  git(cwd, "rm", "-q", "--cached", "src/uncached.ts");
  write("src/spaces.ts", lines("spaces").replaceAll("line", "  line"));
  write("src/touched.ts", lines("touched"));
  chmodSync(join(cwd, "src/mode.ts"), 0o755);
  write("src/naïve.ts", edited("naïve"));
  write("src/new file.ts", lines("new"));
  write("src/new-binary.bin", "\0\x01\x02");
  write("large.txt", "b".repeat(oversized));
  rmSync(join(cwd, "link"));
  symlinkSync("src/both.ts", join(cwd, "link"));
  return cwd;
}

/** Cookies of someone who has seen every first-run notice, so none covers the review. */
export const SEEN = {
  "plannotator-plan-look-choice-resolved": "true",
  "plannotator-edit-mode-announcement-seen": "3",
  "plannotator-announce-tui-herdr-seen": "1",
  "plannotator-announce-inbox-seen": "1",
  "plannotator-announce-ask-session-seen": "1",
  "plannotator-announce-agent-tool-seen": "1",
  "plannotator-guide-intro-seen": "2",
  "plannotator-guide-hint-acked": "true",
  "plannotator-review-dest-spotlight-seen": "1",
  "plannotator-auto-viewed-notice-seen": "1",
};

export interface ReviewSession {
  url: string;
  /** What the review printed for the agent, once it is decided. */
  decision: Promise<string>;
  stop(): Promise<void>;
}

/**
 * A code review in `cwd` with its own home and data dir: no Inbox, no AI, no
 * network, no browser. `build` is a CLI binary (the Bun server), or a checkout
 * whose Pi extension is built (`bun run build:pi`; the Node server).
 */
export async function startReview(build: string, cwd: string): Promise<ReviewSession> {
  const { dir: home, remove } = scratch("run");
  const ready = join(home, "ready.jsonl");
  const child = Bun.spawn(statSync(build).isDirectory() ? ["node", join(import.meta.dir, "pi-review.mjs"), build] : [build, "review"], {
    cwd,
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
      PLANNOTATOR_DATA_DIR: join(home, "data"),
      PLANNOTATOR_READY_FILE: ready,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
      PLANNOTATOR_REMOTE: "0",
      PLANNOTATOR_INBOX_CONNECT: "0",
      PLANNOTATOR_AI: "disabled",
      PLANNOTATOR_UPDATE_CHECK: "0",
      PLANNOTATOR_GIT_REMOTE_CHECK: "0",
    },
  });
  const decision = new Response(child.stdout).text();
  const stop = async () => {
    child.kill();
    await child.exited;
    remove();
  };
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline && child.exitCode === null) {
    const text = existsSync(ready) ? readFileSync(ready, "utf8") : "";
    if (text.includes("\n")) return { url: (JSON.parse(text.split("\n")[0]!) as { url: string }).url, decision, stop };
    await Bun.sleep(2);
  }
  await stop();
  throw new Error(`${build} review was not ready in ${cwd}`);
}
