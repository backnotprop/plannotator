/**
 * Plan Storage Utility
 *
 * Saves plans and annotations to ~/.plannotator/plans/
 * Cross-platform: works on Windows, macOS, and Linux.
 *
 * Runtime-agnostic: uses only node:fs, node:path, node:os.
 */

import { join, resolve, sep } from "path";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, rmSync } from "fs";
import { sanitizeTag } from "./project";
import { resolveUserPath } from "./resolve-file";
import { getPlannotatorDataDir } from "./data-dir";

/**
 * Get the plan storage directory, creating it if needed.
 * Cross-platform: uses os.homedir() for Windows/macOS/Linux compatibility.
 * @param customPath Optional custom path. Supports ~ for home directory.
 */
export function getPlanDir(customPath?: string | null): string {
  let planDir: string;

  if (customPath?.trim()) {
    planDir = resolveUserPath(customPath);
  } else {
    planDir = join(getPlannotatorDataDir(), "plans");
  }

  mkdirSync(planDir, { recursive: true });
  return planDir;
}

/**
 * Extract the first heading from markdown content.
 */
function extractFirstHeading(markdown: string): string | null {
  const match = markdown.match(/^#\s+(.+)$/m);
  if (match) return match[1].trim();
  // An HTML plan: its <title>, else its first <h1>, tags stripped.
  const html = markdown.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ?? markdown.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const text = html?.[1]
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

/**
 * Generate a slug from plan content.
 * Format: {sanitized-heading}-YYYY-MM-DD
 */
export function generateSlug(plan: string): string {
  const date = new Date().toISOString().split("T")[0]; // YYYY-MM-DD

  const heading = extractFirstHeading(plan);
  const slug = heading ? sanitizeTag(heading) : null;

  return slug ? `${slug}-${date}` : `plan-${date}`;
}

/**
 * Save the plan markdown to disk.
 * Returns the full path to the saved file.
 */
export function savePlan(slug: string, content: string, customPath?: string | null): string {
  const planDir = getPlanDir(customPath);
  const filePath = join(planDir, `${slug}.md`);
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

/**
 * Save annotations to disk.
 * Returns the full path to the saved file.
 */
export function saveAnnotations(slug: string, annotationsContent: string, customPath?: string | null): string {
  const planDir = getPlanDir(customPath);
  const filePath = join(planDir, `${slug}.annotations.md`);
  writeFileSync(filePath, annotationsContent, "utf-8");
  return filePath;
}

/**
 * Save the final snapshot on approve/deny.
 * Combines plan and annotations into a single file with status suffix.
 * Returns the full path to the saved file.
 */
export function saveFinalSnapshot(
  slug: string,
  status: "approved" | "denied",
  plan: string,
  annotations: string,
  customPath?: string | null,
  format: "markdown" | "html" = "markdown",
): string {
  const planDir = getPlanDir(customPath);
  // An HTML plan keeps its ending so the archive renders it as the page; its
  // annotations live only in `{slug}.annotations.md` (markdown appended after
  // a page would land outside its </html>).
  const filePath = join(planDir, `${slug}-${status}.${format === "html" ? "html" : "md"}`);

  // Combine plan with annotations appended
  let content = plan;
  if (format !== "html" && annotations && annotations !== "No changes detected.") {
    content += "\n\n---\n\n" + annotations;
  }

  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

// --- Plan Archive ---

import type { ArchivedPlan } from '@plannotator/core/storage-types';
export type { ArchivedPlan };

/**
 * Parse an archive filename into metadata.
 * Handles both old (DATE-heading-status.md) and new (heading-DATE-status.md) formats.
 */
export function parseArchiveFilename(filename: string): ArchivedPlan | null {
  // Skip non-decision files
  if (filename.endsWith(".annotations.md") || filename.endsWith(".diff.md")) return null;

  const base = filename.replace(/\.(md|html)$/, "");

  // Extract status suffix
  let status: ArchivedPlan["status"] = "unknown";
  let slug = base;
  if (base.endsWith("-approved")) {
    status = "approved";
    slug = base.slice(0, -"-approved".length);
  } else if (base.endsWith("-denied")) {
    status = "denied";
    slug = base.slice(0, -"-denied".length);
  } else {
    // Skip plain files (no decision status)
    return null;
  }

  // Extract date (YYYY-MM-DD) — could be anywhere in the slug
  const dateMatch = slug.match(/(\d{4}-\d{2}-\d{2})/);
  const date = dateMatch ? dateMatch[1] : "";

  // Title: remove date, convert hyphens to spaces, trim
  const title = slug
    .replace(/\d{4}-\d{2}-\d{2}/, "")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, " ")
    .trim() || "Untitled Plan";

  return { filename, title, date, timestamp: "", status, size: 0 };
}

/**
 * List all archived plans (approved/denied decision snapshots).
 * Returns plans sorted by date descending.
 */
export function listArchivedPlans(customPath?: string | null): ArchivedPlan[] {
  const planDir = getPlanDir(customPath);
  try {
    const entries = readdirSync(planDir);
    const plans: ArchivedPlan[] = [];
    for (const entry of entries) {
      if (!entry.endsWith(".md") && !entry.endsWith(".html")) continue;
      const parsed = parseArchiveFilename(entry);
      if (!parsed) continue;
      try {
        const stat = statSync(join(planDir, entry));
        parsed.size = stat.size;
        parsed.timestamp = stat.mtime.toISOString();
      } catch { /* keep defaults */ }
      plans.push(parsed);
    }
    return plans.sort((a, b) => b.date.localeCompare(a.date) || b.timestamp.localeCompare(a.timestamp));
  } catch {
    return [];
  }
}

/**
 * Read an archived plan file by filename.
 * Returns null if the file doesn't exist or on read error.
 */
export function readArchivedPlan(filename: string, customPath?: string | null): string | null {
  const planDir = getPlanDir(customPath);
  const filePath = resolve(planDir, filename);
  // Guard against path traversal (resolve + trailing separator, matching reference-handlers.ts)
  if (!filePath.startsWith(planDir + sep)) return null;
  try {
    return readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

/**
 * What the archive routes answer for one archived plan: an `.html` snapshot
 * (an HTML plan) as the page itself, like annotate's HTML files, so the viewer
 * renders it rather than showing its source; anything else as markdown.
 */
export function archivedPlanDocument(
  filename: string,
  content: string,
): { markdown: string; renderAs?: "html"; rawHtml?: string } {
  return /\.html$/i.test(filename) ? { markdown: "", renderAs: "html", rawHtml: content } : { markdown: content };
}

// --- Version History ---

/**
 * Get the history directory for a project/slug combination, creating it if needed.
 * History is always stored in ~/.plannotator/history/{project}/{slug}/.
 * Not affected by the customPath setting (that only affects decision saves).
 */
export function getHistoryDir(project: string, slug: string): string {
  const historyDir = join(getPlannotatorDataDir(), "history", project, slug);
  mkdirSync(historyDir, { recursive: true });
  return historyDir;
}

/**
 * Determine the next version number by scanning existing files.
 * Returns 1 if no versions exist, otherwise max + 1.
 */
function getNextVersionNumber(historyDir: string): number {
  try {
    const entries = readdirSync(historyDir);
    let max = 0;
    for (const entry of entries) {
      const match = entry.match(/^(\d+)\.md$/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > max) max = num;
      }
    }
    return max + 1;
  } catch {
    return 1;
  }
}

/** The agent session that submitted a plan version, as plan review knows it (its host, session id and name). */
export interface HistoryAgent {
  host: string;
  session: string;
  name: string | null;
}

/** A version's agent file beside it: `NNN.agent.json` (never matched by the `NNN.md` scans). */
export const historyAgentFile = (version: number) => `${String(version).padStart(3, "0")}.agent.json`;

/**
 * Two plan texts that differ only in line endings are the same plan: a file saved on Windows has `\r\n`, an
 * editor gives it back with `\n` (#3800). Core's `planTextLines` does the same; plan review may not import Plans'
 * modules (packages/server/plans-capability.test.ts), so the rule is repeated here.
 */
export const samePlanText = (a: string, b: string): boolean =>
  a === b || a.replace(/\r\n?/g, "\n") === b.replace(/\r\n?/g, "\n");

/**
 * Save a plan version to the history directory.
 * Deduplication: if the latest version holds the same text (`samePlanText`), skip saving.
 * Returns the version number, file path, and whether a new file was created.
 * `agent`: the session that submitted it, written first beside it (`NNN.agent.json`), so the Inbox can say that
 * agent is working on the plan while that session is live; none known, no file (and none left from before). Plan
 * review passes one only while Plans is on (apps/hook/server/index.ts), so off it writes nothing new.
 */
export function saveToHistory(
  project: string,
  slug: string,
  plan: string,
  options: { agent?: HistoryAgent | null } = {},
): { version: number; path: string; isNew: boolean } {
  const historyDir = getHistoryDir(project, slug);
  const nextVersion = getNextVersionNumber(historyDir);

  // Deduplicate: the latest version holds the same text (line endings aside; its bytes stay as they were).
  if (nextVersion > 1) {
    const latestPath = join(historyDir, `${String(nextVersion - 1).padStart(3, "0")}.md`);
    try {
      const existing = readFileSync(latestPath, "utf-8");
      if (samePlanText(existing, plan)) {
        return { version: nextVersion - 1, path: latestPath, isNew: false };
      }
    } catch {
      // File read failed, proceed with saving
    }
  }

  const fileName = `${String(nextVersion).padStart(3, "0")}.md`;
  const filePath = join(historyDir, fileName);
  const agentPath = join(historyDir, historyAgentFile(nextVersion));
  try {
    if (options.agent) writeFileSync(agentPath, JSON.stringify({ host: options.agent.host, session: options.agent.session, name: options.agent.name }), "utf-8");
    else rmSync(agentPath, { force: true });
  } catch {
    // The version without its agent: the Inbox only says less.
  }
  writeFileSync(filePath, plan, "utf-8");
  return { version: nextVersion, path: filePath, isNew: true };
}

/**
 * Save a durable record of submitted annotate feedback (#678).
 *
 * Annotate submissions settle a decision promise whose consumer (the invoking
 * CLI/agent) may have timed out and stopped listening. The plan flow persists
 * its decisions via saveFinalSnapshot; annotate had no equivalent, so a submit
 * whose caller was gone deleted the draft and left the feedback nowhere. This
 * writes the record next to the file's annotate version history:
 *
 *   {DATA_DIR}/history/{project}/{slug}/submissions/{timestamp}.md
 *
 * The `submissions/` subdirectory keeps these out of the numeric NNN.md
 * version scans above (getNextVersionNumber / listVersions / listProjectPlans
 * all match files directly in the slug directory only). Filenames are
 * filesystem-safe ISO timestamps (colons/dots replaced) with a collision
 * counter so rapid successive submits never overwrite each other.
 *
 * Returns the full path to the saved file. Throws on write failure — callers
 * (persistAnnotateSubmission) catch and degrade.
 */
export function saveAnnotateSubmission(project: string, slug: string, content: string): string {
  const submissionsDir = join(getHistoryDir(project, slug), "submissions");
  mkdirSync(submissionsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let filePath = join(submissionsDir, `${stamp}.md`);
  for (let n = 2; existsSync(filePath); n++) {
    filePath = join(submissionsDir, `${stamp}-${n}.md`);
  }
  writeFileSync(filePath, content, "utf-8");
  return filePath;
}

/**
 * Read a specific version's content from history.
 * Returns null if the version doesn't exist or on read error.
 */
export function getPlanVersion(
  project: string,
  slug: string,
  version: number
): string | null {
  const historyDir = join(getPlannotatorDataDir(), "history", project, slug);
  const fileName = `${String(version).padStart(3, "0")}.md`;
  const filePath = join(historyDir, fileName);

  try {
    return readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

/**
 * Get the file path for a specific version in history.
 * Returns null if the version file doesn't exist.
 */
export function getPlanVersionPath(
  project: string,
  slug: string,
  version: number
): string | null {
  const historyDir = join(getPlannotatorDataDir(), "history", project, slug);
  const fileName = `${String(version).padStart(3, "0")}.md`;
  const filePath = join(historyDir, fileName);
  return existsSync(filePath) ? filePath : null;
}

/**
 * Get the number of versions stored for a project/slug.
 * Returns 0 if the directory doesn't exist.
 */
export function getVersionCount(project: string, slug: string): number {
  const historyDir = join(getPlannotatorDataDir(), "history", project, slug);
  try {
    const entries = readdirSync(historyDir);
    return entries.filter((e) => /^\d+\.md$/.test(e)).length;
  } catch {
    return 0;
  }
}

/**
 * List all versions for a project/slug with metadata.
 * Returns versions sorted ascending by version number.
 */
export function listVersions(
  project: string,
  slug: string
): Array<{ version: number; timestamp: string }> {
  const historyDir = join(getPlannotatorDataDir(), "history", project, slug);
  try {
    const entries = readdirSync(historyDir);
    const versions: Array<{ version: number; timestamp: string }> = [];
    for (const entry of entries) {
      const match = entry.match(/^(\d+)\.md$/);
      if (match) {
        const version = parseInt(match[1], 10);
        const filePath = join(historyDir, entry);
        try {
          const stat = statSync(filePath);
          versions.push({ version, timestamp: stat.mtime.toISOString() });
        } catch {
          versions.push({ version, timestamp: "" });
        }
      }
    }
    return versions.sort((a, b) => a.version - b.version);
  } catch {
    return [];
  }
}

/**
 * List all plan slugs stored for a project.
 * Returns slugs sorted by most recently modified first.
 */
export function listProjectPlans(
  project: string
): Array<{ slug: string; versions: number; lastModified: string }> {
  const projectDir = join(getPlannotatorDataDir(), "history", project);
  try {
    const entries = readdirSync(projectDir, { withFileTypes: true });
    const plans: Array<{ slug: string; versions: number; lastModified: string }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const slugDir = join(projectDir, entry.name);
      const files = readdirSync(slugDir).filter((f) => /^\d+\.md$/.test(f));
      if (files.length === 0) continue;

      // Find most recent file modification time
      let latest = 0;
      for (const file of files) {
        try {
          const mtime = statSync(join(slugDir, file)).mtime.getTime();
          if (mtime > latest) latest = mtime;
        } catch { /* skip */ }
      }

      plans.push({
        slug: entry.name,
        versions: files.length,
        lastModified: latest ? new Date(latest).toISOString() : "",
      });
    }
    return plans.sort((a, b) => b.lastModified.localeCompare(a.lastModified));
  } catch {
    return [];
  }
}

/**
 * How recently a plan's history chain must have been written to for a plan
 * with the same heading, arriving on a later date, to continue it (#1679).
 *
 * 48 hours covers a plan revised across midnight (UTC or local) and a review
 * resumed the next day, including the reported case (v1 at 20:02Z, the
 * revision about 39h later). A same-heading plan after two days of silence
 * starts a fresh chain, so a generic heading such as "Implementation Plan" is
 * not merged across unrelated work forever. Every saved version refreshes the
 * window, so a plan that is actively revised keeps one chain however long it
 * runs.
 */
export const PLAN_HISTORY_CONTINUE_WINDOW_MS = 48 * 60 * 60 * 1000;

const HISTORY_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Resolve which history directory a plan under review should append to.
 *
 * `generateSlug` stamps the current date into the slug, because the archive
 * filenames under `~/.plannotator/plans/` are keyed by it: `parseArchiveFilename`
 * reads the date back out and `listArchivedPlans` sorts on it. Version history
 * wants a key that stays put, so a review spanning midnight keeps appending to
 * the chain it started instead of opening a second one that looks like a plan
 * with no history at all (empty Versions tab, no diff). The date in a history
 * directory name therefore records when the chain STARTED.
 *
 * Given today's dated slug, the rule, in order:
 *
 * 1. `current` (the slug an open review server already writes to) is kept while
 *    the plan's heading still names it, so revisions in one session never
 *    change chains.
 * 2. Today's directory, when it already holds versions: same-day behavior is
 *    unchanged.
 * 3. The most recently written `{base}-YYYY-MM-DD` chain of this project that
 *    is not dated after today, when its newest version is within
 *    PLAN_HISTORY_CONTINUE_WINDOW_MS of `now`. Recency is the saved file's
 *    mtime, so the UTC date in the directory name plays no part.
 * 4. Otherwise today's slug: a new chain.
 *
 * Directories with no `NNN.md` are skipped by `listProjectPlans`, so an empty
 * one left by an interrupted run cannot take over. A candidate must match the
 * date shape exactly, which keeps two plans apart when one slug is a prefix of
 * another (`wave-s2` vs `wave-s2-inference-capacity`) and leaves annotate
 * mode's content-hashed slugs alone. Nothing on disk is renamed or migrated.
 */
export function resolveHistorySlug(
  project: string,
  datedSlug: string,
  options: { now?: Date; current?: string } = {},
): string {
  const dateSuffix = datedSlug.match(/-(\d{4}-\d{2}-\d{2})$/);
  if (!dateSuffix) return datedSlug;

  const startedOn = dateSuffix[1];
  const base = datedSlug.slice(0, -dateSuffix[0].length);
  const chainDate = (slug: string): string | null => {
    if (!slug.startsWith(`${base}-`)) return null;
    const date = slug.slice(base.length + 1);
    return HISTORY_DATE.test(date) ? date : null;
  };

  if (options.current && chainDate(options.current) !== null) return options.current;

  const now = (options.now ?? new Date()).getTime();
  let best: { slug: string; date: string; mtime: number } | null = null;
  for (const plan of listProjectPlans(project)) {
    if (plan.slug === datedSlug) return datedSlug;
    const date = chainDate(plan.slug);
    if (date === null || date > startedOn) continue;
    const mtime = plan.lastModified ? Date.parse(plan.lastModified) : 0;
    if (!best || mtime > best.mtime || (mtime === best.mtime && date > best.date)) {
      best = { slug: plan.slug, date, mtime };
    }
  }

  if (best && best.mtime > 0 && now - best.mtime <= PLAN_HISTORY_CONTINUE_WINDOW_MS) return best.slug;
  return datedSlug;
}

/**
 * Pick the history project AND slug a plan appends to (#2197). `projects` is
 * the order to look for an EXISTING chain in; the first one is also where a
 * new chain starts. The Claude Code hosts pass the CLI's current folder's
 * project first and the session root's second: a session that `cd`s into
 * another repository between two submits keeps one chain (the second submit
 * finds the first's chain under the root's project), while a plan whose chain
 * the current folder's project holds, and every new plan, land exactly where
 * they did before this rule. So a nested clone keeps its own new plans, and
 * two clones' same-heading plans never merge.
 *
 * Each candidate runs `resolveHistorySlug` unchanged (its 48 h rule applies
 * per project). One candidate (every other host) is exactly
 * `resolveHistorySlug`.
 */
export function resolveHistoryChain(
  projects: readonly string[],
  datedSlug: string,
  options: { now?: Date; current?: string } = {},
): { project: string; slug: string } {
  const candidates = [...new Set(projects.filter((project) => project))];
  const home = candidates[0] ?? "_unknown";
  for (const project of candidates) {
    const slug = resolveHistorySlug(project, datedSlug, options);
    if (getVersionCount(project, slug) > 0) return { project, slug };
  }
  return { project: home, slug: resolveHistorySlug(home, datedSlug, options) };
}
