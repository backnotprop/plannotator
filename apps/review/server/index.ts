/**
 * Code Review Ephemeral Server
 *
 * Spawned to serve the code review UI for git diffs.
 * Supports both local and remote sessions.
 *
 * Usage:
 *   bun apps/review/server/index.ts           # Unstaged changes (git diff)
 *   bun apps/review/server/index.ts --staged  # Staged changes
 *   bun apps/review/server/index.ts main      # Diff against ref
 *   bun apps/review/server/index.ts HEAD~5..HEAD  # Commit range
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" for remote, "0"/"false" for local
 *   PLANNOTATOR_PORT   - Fixed port to use (default: random locally, 19432 for remote)
 */

import { $ } from "bun";
import { semDiffSourcesFromDir } from "@plannotator/shared/sem-diff-assets";
import { fileURLToPath } from "node:url";
import {
  startReviewServer,
  handleReviewServerReady,
} from "@plannotator/server/review";

// Embed the built HTML at compile time
// @ts-ignore - Bun import attribute for text
import indexHtml from "../dist/index.html" with { type: "text" };
const htmlContent = indexHtml as unknown as string;

// Parse CLI arguments
const args = process.argv.slice(2);
const isStaged = args.includes("--staged");
const gitRef = args.filter((arg) => arg !== "--staged").join(" ").trim();

// Build git diff command
let diffCommand: string[];
if (isStaged) {
  diffCommand = ["git", "diff", "--no-ext-diff", "--staged"];
} else if (gitRef) {
  diffCommand = ["git", "diff", "--no-ext-diff", gitRef];
} else {
  diffCommand = ["git", "diff", "--no-ext-diff"];
}

// Execute git diff
let rawPatch = "";
try {
  const result = await $`${diffCommand}`.quiet();
  rawPatch = result.text();
} catch (err) {
  console.error("Failed to get git diff:", err);
  process.exit(1);
}

// Determine display ref for UI
let displayRef: string;
if (isStaged) {
  displayRef = "--staged";
} else if (gitRef) {
  displayRef = gitRef;
} else {
  displayRef = "working tree";
}

// Start the review server
const server = await startReviewServer({
  rawPatch,
  gitRef: displayRef,
  htmlContent,
  semDiff: semDiffSourcesFromDir(fileURLToPath(new URL("../dist/sem-diff", import.meta.url))),
  // This dev server emits the full decision JSON below — feedback included on
  // approve — so it advertises approve-with-notes (spec §6.4).
  approvalNotesSupported: true,
  onReady: async (url, isRemote, port) => {
    await handleReviewServerReady(url, isRemote, port);
    console.error(`Code review at ${url}`);
    if (isRemote) {
      console.error(`(Remote mode detected — if no browser opens automatically, use the URL above)`);
    }
  },
});

// Wait for user feedback submission
const result = await server.waitForDecision();

// Give browser time to receive response and update UI
await Bun.sleep(500);

// Cleanup (awaited: an external presentation closes before the exit)
await server.stop();

// Output the feedback as JSON
console.log(
  JSON.stringify({
    gitRef: displayRef,
    approved: result.approved,
    ...(result.snapshot && { snapshot: result.snapshot }),
    feedback: result.feedback,
    annotations: result.annotations,
  }, null, 2)
);

process.exit(0);
