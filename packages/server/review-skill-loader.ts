/**
 * Review Skill Loader
 *
 * A custom review is a curated Agent Skill. This loader discovers skills in the
 * user's *global* skill roots, filters them to the ones the user explicitly
 * curated in `${PLANNOTATOR_DATA_DIR}/review-skills.json`, and maps each into a
 * ResolvedReviewProfile whose `instructions` is the skill's SKILL.md body.
 *
 * Server-side (node:fs). Vendored to Pi. The runtime-agnostic prompt-composition
 * spine lives in @plannotator/shared/review-profiles; this file only does disk
 * I/O + curation, then hands a ResolvedReviewProfile to that composer.
 *
 * Trust model: the person's own skills (`~/.claude/skills`,
 * `~/.codex/skills`, `~/.config/opencode/skills`, `~/.config/agents/skills`,
 * the claude.ai-synced `~/.claude/skills/synced/<account>/`) plus skills from
 * user-installed harness plugins (plugin-skills.ts), honoring
 * the standard env overrides (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`,
 * `OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME`). A local code review also reads the
 * repository's skills from its working tree; nothing else reads a repository
 * (@plannotator/shared/skill-sources decides). See docs/custom-reviews.md.
 *
 * Skip-and-log discipline: an unreadable dir / file is skipped with one log
 * line and never throws. Read on each request — no file watching, no cache,
 * except which clone a working tree belongs to (repoKeyOf), asked of git once.
 */

import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { access, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { discoverPluginSkills, discoverPluginSkillsAsync } from "./plugin-skills";
import { opencodeConfigDir } from "./plugin-skills-opencode";
import {
  type DiscoveredSkill,
  isDir,
  isDirAsync,
  isScratchDir,
  isScratchDirAsync,
  listSubdirs,
  listSubdirsAsync,
  sandboxAllows,
  sandboxAllowsAsync,
  type SkillRoot,
  skillsInside,
  skillsInsideAsync,
} from "./skill-dirs";
import {
  enabledFor,
  type EnabledSkills,
  encodeSkillId,
  NO_ENABLED_SKILLS,
  NO_REVIEW_SUBJECT,
  REPO_SKILL_DIRS,
  type RepoKey,
  repoKey,
  type ReviewSubject,
  type SkillId,
  type SkillOrigin,
  type SkillPlace,
  skillPlace,
  type SkillSource,
  sourcesFor,
  withEnabled,
} from "@plannotator/shared/skill-sources";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import {
  BUILTIN_DEFAULT_PROFILE,
  type ResolvedReviewProfile,
  type ReviewProfilesResponse,
} from "@plannotator/shared/review-profiles";

/**
 * The longest SKILL.md body put in the review prompt itself. Codex, Cursor,
 * OpenCode and Pi take the prompt as one command-line argument, and a command
 * line has a ceiling (32,767 characters in all on Windows, 128 KiB for one
 * argument on Linux). A longer body is not dropped or cut: the prompt tells
 * the agent to read the whole SKILL.md from disk instead (skillFileInstructions).
 * (Through 0.28.61 a longer skill was dropped, with only a log line.)
 */
export const MAX_SKILL_BODY_LEN = 20_000;

export type { DiscoveredSkill, SkillRoot } from "./skill-dirs";

/** A discovered skill and whose it is: the person's own or the repository's. */
export interface SkillWithOrigin extends DiscoveredSkill {
  origin: SkillOrigin;
  /**
   * Every root a skill of this id was found under, `root` (the clash winner) first, when there is more than one:
   * a skill the installer put in both `~/.claude/skills` and `~/.agents/skills` loads in Claude Code and in Pi,
   * so the Inbox offers it to both (#6770).
   */
  roots?: SkillRoot[];
}

// ---------------------------------------------------------------------------
// Root resolution
// ---------------------------------------------------------------------------

/**
 * The ordered global skill roots, honoring env overrides. First-seen wins on a
 * cross-root name clash, so order matters: Claude → Codex → OpenCode → universal
 * → Pi → Claude's claude.ai-synced account folders.
 *
 * Roots that resolve (via realpath) to the same on-disk directory are deduped,
 * keeping the first occurrence.
 */
export function resolveGlobalSkillRoots(): Array<{ dir: string; root: SkillRoot }> {
  // Prefer $HOME (where the user's dotfiles live, and what every other skill
  // tool keys off), falling back to the OS home. homedir() caches at process
  // start and ignores a later HOME, so $HOME is also what makes this testable.
  const home = process.env.HOME?.trim() || homedir();
  const claudeHome = process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  const codexHome = process.env.CODEX_HOME?.trim() || join(home, ".codex");
  // Universal root. Two locations are in the wild: the documented/de-facto
  // ~/.agents/skills (where the installer puts skills and Claude symlinks them)
  // and the XDG path ${XDG_CONFIG_HOME:-~/.config}/agents/skills. Scan both; the
  // realpath dedup below collapses them when they point at the same dir.
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const opencodeConfig = opencodeConfigDir(home);
  const piAgentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent");

  const candidates: Array<{ dir: string; root: SkillRoot }> = [
    { dir: join(claudeHome, "skills"), root: "claude" },
    { dir: join(codexHome, "skills"), root: "codex" },
    { dir: join(opencodeConfig, "skills"), root: "opencode" },
    { dir: join(opencodeConfig, "skill"), root: "opencode" },
    { dir: join(home, ".agents", "skills"), root: "universal" },
    { dir: join(configHome, "agents", "skills"), root: "universal" },
    // Pi's own skill folder (`$PI_CODING_AGENT_DIR/skills`, default `~/.pi/agent/skills`), seen only by Pi (#6770).
    { dir: join(piAgentDir, "skills"), root: "pi" },
  ];
  // Skills Claude Code synced from claude.ai: one folder per account under
  // skills/synced/, each a skills root of its own, after every other root.
  const synced = join(claudeHome, "skills", "synced");
  if (sandboxAllows(synced) && isDir(synced)) {
    for (const account of listSubdirs(synced)) candidates.push({ dir: join(synced, account), root: "claude" });
  }

  // Dedup by realpath so two roots pointing at the same dir (e.g. via a symlink,
  // or CLAUDE_CONFIG_DIR and CODEX_HOME aimed at one place) collapse to one.
  // Keep first occurrence.
  const seen = new Set<string>();
  const roots: Array<{ dir: string; root: SkillRoot }> = [];
  for (const candidate of candidates) {
    let key: string;
    try {
      key = realpathSync(candidate.dir);
    } catch {
      // Dir doesn't exist or is unreadable; key on the literal path so a
      // non-existent root still dedupes against an identical literal.
      key = candidate.dir;
    }
    if (process.env.PLANNOTATOR_TEST_SANDBOX && !isScratchDir(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(candidate);
  }
  return roots;
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/**
 * Discover skills from the sources a review of `subject` may read
 * (@plannotator/shared/skill-sources decides which; this only reads them):
 * for a local review, the repository's skill folders in its working tree, then
 * the global roots, then skills from installed harness plugins.
 * A skill is any directory containing a SKILL.md. A folder skill's
 * `name` is its directory name. A plugin skill's is spelled the way its
 * harness invokes it (plugin-skills.ts).
 *
 * Container layout: roots are walked one extra level so the catalog layout
 * `skills/<category>/<skill>/SKILL.md` is found, matching the reference walk.
 * A child dir that itself holds a SKILL.md is taken as the skill and not
 * descended into.
 *
 * Dedup by skill id (skillIdOf): first-seen wins, ordered repository → Claude →
 * Codex → OpenCode → universal → claude.ai-synced → plugins. A repository's
 * skill and the person's own of the same name are two skills, both listed;
 * among the person's own, their folders hide a plugin skill of the same name.
 */
export function discoverSkills(subject: ReviewSubject): SkillWithOrigin[] {
  return firstById(sourcesFor(subject, resolveGlobalSkillRoots()).flatMap(skillsFrom));
}

/** Which skill `skill` is, as the picker and a launch name it. */
export function skillIdOf(skill: SkillWithOrigin): SkillId {
  return { origin: skill.origin.kind, name: skill.name };
}

/** Keep the first skill of each id, in order: an earlier source wins a clash; the roots it lost to it are noted (`roots`). */
function firstById(skills: readonly SkillWithOrigin[]): SkillWithOrigin[] {
  const byId = new Map<string, SkillWithOrigin>();
  for (const skill of skills) {
    const id = encodeSkillId(skillIdOf(skill));
    const kept = byId.get(id);
    if (!kept) byId.set(id, skill);
    else if (!(kept.roots ?? [kept.root]).includes(skill.root)) byId.set(id, { ...kept, roots: [...(kept.roots ?? [kept.root]), skill.root] });
  }
  return [...byId.values()];
}

/** Read the skills in one source. A missing or unreadable source has none. */
function skillsFrom(source: SkillSource): SkillWithOrigin[] {
  switch (source.kind) {
    case "root":
      return skillsInFolder(source.dir, source.root, PERSONAL);
    case "plugins":
      return discoverPluginSkills().map((skill) => ({ ...skill, origin: PERSONAL }));
    case "worktree": {
      const origin: SkillOrigin = { kind: "repo", key: source.key };
      return REPO_SKILL_DIRS.flatMap(({ path, root }) => skillsInFolder(join(source.repo, path), root, origin));
    }
  }
}

const PERSONAL: SkillOrigin = { kind: "personal" };

const repoKeys = new Map<string, RepoKey>();

/**
 * The clone the working tree at `tree` belongs to: the main folder of its git
 * common dir, so every worktree of one clone shares a key and a skill enabled
 * in one is enabled in all. Asked of git once per working tree per process, as
 * a synchronous `git rev-parse`: the review servers build a review's subject
 * inside request handlers that snapshot their state before any await. A tree
 * git cannot place (a jj repository without git, git before 2.31) is keyed by
 * its own folder, remembered the same way, so it logs once.
 */
export function repoKeyOf(tree: string): RepoKey {
  const known = repoKeys.get(tree);
  if (known) return known;
  const key = repoKey(cloneMainFolder(tree) ?? tree);
  repoKeys.set(tree, key);
  return key;
}

function cloneMainFolder(tree: string): string | null {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: tree,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      windowsHide: true,
    }).trim();
    if (common) return basename(common) === ".git" ? dirname(common) : common;
    throw new Error("git printed no common dir");
  } catch (err) {
    console.error(
      `[plannotator] Could not tell which clone ${tree} belongs to (git rev-parse --git-common-dir: ${
        err instanceof Error ? err.message.trim() : String(err)
      }); its repository skills are enabled for this folder alone.`,
    );
    return null;
  }
}

/** The skills in one skills folder, each named after its directory. */
function skillsInFolder(folder: string, root: SkillRoot, origin: SkillOrigin): SkillWithOrigin[] {
  if (!existsSync(folder)) return [];
  return skillsInside(folder).map((dir) => ({
    name: dir.replace(/^.*[\\/]/, ""),
    sourcePath: dir,
    skillMdPath: join(dir, "SKILL.md"),
    root,
    origin,
  }));
}

/** Async counterpart of `resolveGlobalSkillRoots` for non-blocking discovery. */
export async function resolveGlobalSkillRootsAsync(): Promise<Array<{ dir: string; root: SkillRoot }>> {
  const home = process.env.HOME?.trim() || homedir();
  const claudeHome = process.env.CLAUDE_CONFIG_DIR?.trim() || join(home, ".claude");
  const codexHome = process.env.CODEX_HOME?.trim() || join(home, ".codex");
  const configHome = process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const opencodeConfig = opencodeConfigDir(home);
  const piAgentDir = process.env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent");

  const candidates: Array<{ dir: string; root: SkillRoot }> = [
    { dir: join(claudeHome, "skills"), root: "claude" },
    { dir: join(codexHome, "skills"), root: "codex" },
    { dir: join(opencodeConfig, "skills"), root: "opencode" },
    { dir: join(opencodeConfig, "skill"), root: "opencode" },
    { dir: join(home, ".agents", "skills"), root: "universal" },
    { dir: join(configHome, "agents", "skills"), root: "universal" },
    // Pi's own skill folder (`$PI_CODING_AGENT_DIR/skills`, default `~/.pi/agent/skills`), seen only by Pi (#6770).
    { dir: join(piAgentDir, "skills"), root: "pi" },
  ];
  const synced = join(claudeHome, "skills", "synced");
  if ((await sandboxAllowsAsync(synced)) && (await isDirAsync(synced))) {
    for (const account of await listSubdirsAsync(synced)) candidates.push({ dir: join(synced, account), root: "claude" });
  }

  const seen = new Set<string>();
  const roots: Array<{ dir: string; root: SkillRoot }> = [];
  for (const candidate of candidates) {
    let key: string;
    try {
      key = await realpath(candidate.dir);
    } catch {
      key = candidate.dir;
    }
    if (process.env.PLANNOTATOR_TEST_SANDBOX && !(await isScratchDirAsync(key))) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(candidate);
  }
  return roots;
}

async function skillsInFolderAsync(folder: string, root: SkillRoot, origin: SkillOrigin): Promise<SkillWithOrigin[]> {
  try {
    await access(folder);
  } catch {
    return [];
  }
  return (await skillsInsideAsync(folder)).map((dir) => ({
    name: dir.replace(/^.*[\\/]/, ""),
    sourcePath: dir,
    skillMdPath: join(dir, "SKILL.md"),
    root,
    origin,
  }));
}

async function skillsFromAsync(source: SkillSource): Promise<SkillWithOrigin[]> {
  switch (source.kind) {
    case "root":
      return skillsInFolderAsync(source.dir, source.root, PERSONAL);
    case "plugins":
      return (await discoverPluginSkillsAsync()).map((skill) => ({ ...skill, origin: PERSONAL }));
    case "worktree": {
      const origin: SkillOrigin = { kind: "repo", key: source.key };
      const out: SkillWithOrigin[] = [];
      for (const { path, root } of REPO_SKILL_DIRS) {
        out.push(...(await skillsInFolderAsync(join(source.repo, path), root, origin)));
      }
      return out;
    }
  }
}

/** Async counterpart of `discoverSkills` for non-blocking discovery. */
export async function discoverSkillsAsync(subject: ReviewSubject): Promise<SkillWithOrigin[]> {
  const roots = await resolveGlobalSkillRootsAsync();
  const found: SkillWithOrigin[] = [];
  for (const source of sourcesFor(subject, roots)) {
    found.push(...(await skillsFromAsync(source)));
  }
  return firstById(found);
}

// ---------------------------------------------------------------------------
// Body extraction (no frontmatter parsing)
// ---------------------------------------------------------------------------

/**
 * Return the SKILL.md body. We do NOT parse frontmatter — we strip only the
 * leading `---…---` block (a split, not a parse) so we don't inject YAML noise,
 * and return everything after it. CRLF/BOM safe.
 *
 * No leading `---` block → the whole file is the body.
 */
export function stripFrontmatter(raw: string): string {
  // Tolerate a UTF-8 BOM and either line ending.
  const text = raw.replace(/^﻿/, "");
  const match = text.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!match) return text;
  return text.slice(match[0].length);
}

/**
 * True iff the skill directory carries files beyond SKILL.md — `references/`,
 * `scripts/`, or `assets/` the body may point at by relative path. An unreadable
 * dir is treated as no extra files; never throws.
 */
function skillHasExtraFiles(sourcePath: string): boolean {
  let entries: string[];
  try {
    entries = readdirSync(sourcePath);
  } catch {
    return false;
  }
  return entries.some((name) => name !== "SKILL.md");
}

/**
 * The one line prepended to a skill's instructions when it carries extra files,
 * pointing the agent at the skill's REAL directory (read-only, no copy). The
 * agent's working directory is the repository under review, not the skill dir,
 * so relative references/scripts/assets must resolve against this absolute base.
 * The agent reads those files on demand (progressive disclosure) straight from
 * where the skill already lives — which it can, since it shares the filesystem.
 */
/**
 * The instructions of a skill too long for the prompt (MAX_SKILL_BODY_LEN):
 * where its SKILL.md is, read whole, before anything else.
 */
export function skillFileInstructions(skillMdPath: string, skillDir: string): string {
  return `This review's instructions are too long to fit in this prompt, so they are in a file. Before you start, read all of ${skillMdPath} (every line; skip only the frontmatter between the --- lines at the top) and follow it as your review instructions. Resolve any relative paths in it (e.g. references/, scripts/, assets/) against ${skillDir}: the working directory is the repository under review, not the skill directory.`;
}

function skillFilesPointerLine(skillDir: string): string {
  return `This review skill's files (references, scripts, assets) are at: ${skillDir}\nResolve any relative paths in the instructions below (e.g. references/, scripts/, assets/) against that absolute directory — the working directory is the repository under review, not the skill directory.`;
}

// ---------------------------------------------------------------------------
// Reference catalog (skill mentions in plan/annotate comments)
// ---------------------------------------------------------------------------

/**
 * Discovery bound for the reference catalog, mirroring the bounded-discovery
 * precedent of PLANNOTATOR_FILE_BROWSER_MAX_FILES: the picker never grows
 * past this many skills, however large the roots are.
 */
export const MAX_REFERENCE_SKILLS = 500;

/**
 * Only the head of SKILL.md is read for catalog metadata — frontmatter lives at
 * the top, and this caps I/O per skill regardless of body size. Frontmatter
 * that overflows even this generous bound is treated as truncated and FAILS
 * CLOSED on the invocation flag (see parseSkillFrontmatterMeta) — never open.
 */
const SKILL_META_HEAD_BYTES = 65_536;

/** Descriptions are picker subtitles, not documents. */
const MAX_SKILL_DESCRIPTION_LEN = 200;

/** A skill as served to the comment-composer picker. */
export interface ReferenceSkill {
  name: string;
  root: SkillRoot;
  description?: string;
  /**
   * True when SKILL.md frontmatter carries `disable-model-invocation: true` —
   * the skill can only be invoked by a human, so a model receiving feedback
   * that references it cannot run it. The exported feedback injects such a
   * skill's instructions instead of just naming it (a human referencing a
   * human-only skill IS the human invocation).
   */
  humanOnly: boolean;
  /**
   * Absolute path to the skill directory. Lets the exported feedback name a
   * real location the acting agent can read even when the content endpoint
   * later fails (skill deleted mid-session, unreadable file). Same exposure
   * as `sourcePath` on /api/agents/skills.
   */
  dir: string;
  /** Every root it was found under, when more than one (SkillWithOrigin.roots). */
  roots?: SkillRoot[];
}

/**
 * Read at most `maxBytes` from the start of a file, or null when unreadable.
 * `truncated` reports whether the file continues past the read (the head may
 * have cut frontmatter short — the parser must not fail open on that).
 */
function readFileHead(
  path: string,
  maxBytes: number,
): { text: string; truncated: boolean } | null {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytes = readSync(fd, buf, 0, maxBytes, 0);
    // Truncation means the file CONTINUES past the read — judged from the
    // real size (fstat on the already-open fd), not from `bytes === maxBytes`,
    // which spuriously flagged a file of exactly maxBytes as truncated.
    const truncated = fstatSync(fd).size > bytes;
    return { text: buf.subarray(0, bytes).toString("utf-8"), truncated };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Strip a trailing YAML comment from an unquoted scalar: a `#` preceded by
 * whitespace starts a comment (`true # note` → `true`). Quoted scalars keep
 * their content verbatim; a comment after the closing quote is dropped.
 */
function stripYamlScalarComment(value: string): string {
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    const close = value.indexOf(quote, 1);
    if (close > 0) return value.slice(0, close + 1);
    return value;
  }
  return value.replace(/(^|[ \t])#.*$/, "").trim();
}

/** The truthy spellings accepted for `disable-model-invocation` (YAML 1.1 bools + `1`). */
function isYamlTruthy(value: string): boolean {
  const v = stripYamlScalarComment(value).replace(/^["']|["']$/g, "").toLowerCase();
  return v === "true" || v === "yes" || v === "on" || v === "1";
}

/**
 * Extract the two frontmatter fields the reference picker needs: `description`
 * and `disable-model-invocation`. A deliberate line-scan, not a YAML parser —
 * the same conservative posture as stripFrontmatter. Handles quoted scalars,
 * `>` / `|` block scalars (folded to one line), and trailing `# comments` on
 * the flag value.
 *
 * Failure posture is asymmetric on purpose: `description` may silently come
 * back empty, but the invocation flag guards a safety property (a human-only
 * skill must never be presented as model-invocable). So whenever frontmatter
 * OPENED but no closing `---` was seen — whether the head read truncated the
 * file or the file itself never terminates the block — the scan still honors
 * a flag line it DID see, and fails closed (`humanOnly: true`) when it saw
 * none: the flag could sit past the truncation point, and an unterminated
 * block in a complete file means the frontmatter cannot be trusted at all.
 * A complete file with no leading `---` yields `{ humanOnly: false }` as
 * before. (`options.truncated` is kept for callers but no longer gates the
 * fail-closed path.)
 */
export function parseSkillFrontmatterMeta(
  raw: string,
  _options: { truncated?: boolean } = {},
): {
  description?: string;
  humanOnly: boolean;
} {
  const text = raw.replace(/^﻿/, "");
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  let block: string;
  let failClosed = false;
  if (match) {
    block = match[1];
  } else if (/^---\r?\n/.test(text)) {
    // Frontmatter opened but never closed (truncated head read OR a complete
    // file with an unterminated block): scan what we have, and fail closed on
    // the flag unless a flag line was seen.
    block = text.replace(/^---\r?\n/, "");
    failClosed = true;
  } else {
    return { humanOnly: false };
  }

  const lines = block.split(/\r?\n/);
  let description: string | undefined;
  let humanOnly = false;
  let sawFlag = false;

  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const value = kv[2].trim();

    if (key === "disable-model-invocation") {
      sawFlag = true;
      humanOnly = isYamlTruthy(value);
    } else if (key === "description") {
      if (value === "" || /^[>|][+-]?$/.test(value)) {
        // Block scalar: gather the following indented lines into one line.
        const parts: string[] = [];
        for (let j = i + 1; j < lines.length; j++) {
          if (lines[j].trim() === "") continue;
          if (!/^[ \t]/.test(lines[j])) break;
          parts.push(lines[j].trim());
        }
        description = parts.join(" ");
      } else {
        description = stripYamlScalarComment(value).replace(/^["']|["']$/g, "");
      }
    }
  }

  if (failClosed && !sawFlag) humanOnly = true;
  if (description) description = description.slice(0, MAX_SKILL_DESCRIPTION_LEN);
  return { ...(description ? { description } : {}), humanOnly };
}

/**
 * The reference catalog: every discovered skill (same roots, dedupe, and
 * first-seen precedence as discoverSkills — Claude → Codex → OpenCode →
 * universal → plugin skills) with
 * picker metadata read from the head of its SKILL.md. Read fresh on each call,
 * never cached or persisted server-side (the catalog is ephemeral by design).
 * A skill whose SKILL.md cannot be read is skipped; this never throws.
 */
export function listReferenceSkills(): ReferenceSkill[] {
  return referenceSkillsOf(discoverSkills(NO_REVIEW_SUBJECT));
}

/**
 * The skills in the repository at `repo` alone (`.claude/skills`, then `.agents/skills`), as the reference catalog
 * lists them: the sources a local review of that working tree trusts (`sourcesFor`), without the person's own. The
 * Inbox's picker adds them for a thread's project (#3112).
 */
export function listRepoReferenceSkills(repo: string): ReferenceSkill[] {
  const worktrees = sourcesFor({ kind: "local", repo, key: repoKey(repo) }, []).filter((source) => source.kind === "worktree");
  return referenceSkillsOf(firstById(worktrees.flatMap(skillsFrom)));
}

function referenceSkillsOf(found: SkillWithOrigin[]): ReferenceSkill[] {
  const skills: ReferenceSkill[] = [];
  // Sort BEFORE capping: readdir order is filesystem-dependent, so slicing
  // first would make which 500 survive nondeterministic across machines.
  const discovered = found
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_REFERENCE_SKILLS);
  for (const skill of discovered) {
    const head = readFileHead(skill.skillMdPath, SKILL_META_HEAD_BYTES);
    if (head === null) continue;
    const meta = parseSkillFrontmatterMeta(head.text, { truncated: head.truncated });
    skills.push({ name: skill.name, root: skill.root, ...meta, dir: skill.sourcePath, ...(skill.roots ? { roots: skill.roots } : {}) });
  }
  return skills;
}

const REFERENCE_SKILL_HEAD_CONCURRENCY = 16;

async function readFileHeadAsync(
  path: string,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean } | null> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    const truncated = (await handle.stat()).size > bytesRead;
    return { text: buf.subarray(0, bytesRead).toString("utf-8"), truncated };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}

async function referenceSkillsOfAsync(found: SkillWithOrigin[]): Promise<ReferenceSkill[]> {
  const discovered = found
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_REFERENCE_SKILLS);
  const skills: ReferenceSkill[] = [];
  for (let i = 0; i < discovered.length; i += REFERENCE_SKILL_HEAD_CONCURRENCY) {
    const chunk = discovered.slice(i, i + REFERENCE_SKILL_HEAD_CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (skill): Promise<ReferenceSkill | null> => {
        const head = await readFileHeadAsync(skill.skillMdPath, SKILL_META_HEAD_BYTES);
        if (head === null) return null;
        const meta = parseSkillFrontmatterMeta(head.text, { truncated: head.truncated });
        return { name: skill.name, root: skill.root, ...meta, dir: skill.sourcePath, ...(skill.roots ? { roots: skill.roots } : {}) };
      }),
    );
    for (const item of results) {
      if (item !== null) skills.push(item);
    }
  }
  return skills;
}

/** Non-blocking async counterpart of `listReferenceSkills` for the Inbox server. */
export async function listReferenceSkillsAsync(): Promise<ReferenceSkill[]> {
  return referenceSkillsOfAsync(await discoverSkillsAsync(NO_REVIEW_SUBJECT));
}

/** Non-blocking async counterpart of `listRepoReferenceSkills`: scans only `repo`'s worktree skill folders. */
export async function listRepoReferenceSkillsAsync(repo: string): Promise<ReferenceSkill[]> {
  const worktrees = sourcesFor({ kind: "local", repo, key: repoKey(repo) }, []).filter((source) => source.kind === "worktree");
  const found: SkillWithOrigin[] = [];
  for (const source of worktrees) {
    found.push(...(await skillsFromAsync(source)));
  }
  return referenceSkillsOfAsync(firstById(found));
}

// ---------------------------------------------------------------------------
// Reference content (human-only skill injection into exported feedback)
// ---------------------------------------------------------------------------

/**
 * Injection bound for a referenced skill's SKILL.md body. Same value as
 * MAX_SKILL_BODY_LEN (the "a giant SKILL.md would blow up the prompt" bound),
 * but a separate constant: review profiles DROP an oversized skill, while
 * reference injection TRUNCATES and says so, pointing the agent at the file.
 */
export const MAX_INJECTED_SKILL_CONTENT_LEN = 20_000;

/**
 * Read bound for the content endpoint. The endpoint is unauthenticated on
 * localhost and reachable by a no-cors fetch loop from any page, so the read
 * itself must be bounded — reading a whole multi-GB SKILL.md and then slicing
 * would let response-unreadable requests balloon process RSS. The bound is the
 * frontmatter allowance the catalog already uses (SKILL_META_HEAD_BYTES) plus
 * 4 bytes per capped content char (UTF-8 worst case) and slack, so any file
 * whose frontmatter fits the catalog bound always yields the full
 * MAX_INJECTED_SKILL_CONTENT_LEN characters of body — truncation detection is
 * unchanged for every such file. Exported for the boundary tests only.
 */
export const SKILL_CONTENT_HEAD_BYTES =
  SKILL_META_HEAD_BYTES + MAX_INJECTED_SKILL_CONTENT_LEN * 4 + 4_096;

/** A referenced skill's SKILL.md body, prepared for feedback injection. */
export interface ReferenceSkillContent {
  name: string;
  /** Absolute path to the skill directory. */
  dir: string;
  /** Absolute path to SKILL.md. */
  path: string;
  /** Frontmatter-stripped SKILL.md body, possibly truncated. */
  content: string;
  /** True when the body was cut at MAX_INJECTED_SKILL_CONTENT_LEN. */
  truncated: boolean;
  humanOnly: boolean;
}

/**
 * Read a referenced skill's SKILL.md body for injection into exported
 * feedback.
 *
 * Security: the client-supplied name is only ever MATCHED against the names
 * produced by discoverSkills() — it is never used to build a filesystem path,
 * so traversal sequences, separators, and absolute paths cannot reach outside
 * the discovered roots (they simply match no skill). Because matching is the
 * whole defense, the fast-fail guard rejects only names that can never be a
 * readdir entry (empty, `.`, `..`) — a substring check like `includes("..")`
 * would 404 legitimately discovered directories such as `v1..2`, and POSIX
 * directory names may legitimately contain `\`.
 *
 * The read is bounded (SKILL_CONTENT_HEAD_BYTES): only the head that can
 * contribute to the response is read, so a giant SKILL.md costs bounded
 * memory per request instead of its file size.
 *
 * Returns null (never throws) when the name matches no discovered skill, the
 * file cannot be read, or the body is empty — the client then falls back to
 * naming the skill plus its directory.
 */
function buildReferenceSkillContent(
  skill: SkillWithOrigin,
  head: { text: string; truncated: boolean },
): ReferenceSkillContent | null {
  // Frontmatter is metadata (name, description, invocation flags), not
  // instruction — strip it, matching how review profiles consume skills.
  const meta = parseSkillFrontmatterMeta(head.text, { truncated: head.truncated });
  const raw = head.text.replace(/^﻿/, "");
  // Frontmatter that OPENED but never closed within the head read: when the
  // file continues past the read, the metadata alone exceeds the bound — fall
  // back rather than injecting a screenful of raw YAML as "instructions". (In
  // a complete file the unterminated block keeps its pre-bound behavior: the
  // whole text is the body, exactly as readFileSync produced before.)
  const frontmatterOpened = /^---\r?\n/.test(raw);
  const frontmatterClosed = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.test(raw);
  if (head.truncated && frontmatterOpened && !frontmatterClosed) return null;

  const body = stripFrontmatter(head.text).trim();
  if (!body) return null;

  // `head.truncated` alone marks truncation even when the head yielded fewer
  // than the cap's worth of characters (multibyte-heavy files): the file
  // continues past what was read, and the notice must say so.
  const truncated = head.truncated || body.length > MAX_INJECTED_SKILL_CONTENT_LEN;
  return {
    name: skill.name,
    dir: skill.sourcePath,
    path: skill.skillMdPath,
    content:
      body.length > MAX_INJECTED_SKILL_CONTENT_LEN
        ? body.slice(0, MAX_INJECTED_SKILL_CONTENT_LEN)
        : body,
    truncated,
    humanOnly: meta.humanOnly,
  };
}

export function readReferenceSkillContent(name: string): ReferenceSkillContent | null {
  if (!name || name === "." || name === "..") return null;
  const skill = discoverSkills(NO_REVIEW_SUBJECT).find((s) => s.name === name);
  if (!skill) return null;

  const head = readFileHead(skill.skillMdPath, SKILL_CONTENT_HEAD_BYTES);
  if (head === null) {
    console.error(`[plannotator] Could not read skill "${name}" for reference injection.`);
    return null;
  }
  return buildReferenceSkillContent(skill, head);
}

/** Non-blocking async counterpart of `readReferenceSkillContent` for the Inbox server. */
export async function readReferenceSkillContentAsync(name: string): Promise<ReferenceSkillContent | null> {
  if (!name || name === "." || name === "..") return null;
  const skill = (await discoverSkillsAsync(NO_REVIEW_SUBJECT)).find((s) => s.name === name);
  if (!skill) return null;

  const head = await readFileHeadAsync(skill.skillMdPath, SKILL_CONTENT_HEAD_BYTES);
  if (head === null) {
    console.error(`[plannotator] Could not read skill "${name}" for reference injection.`);
    return null;
  }
  return buildReferenceSkillContent(skill, head);
}

// ---------------------------------------------------------------------------
// Curation
// ---------------------------------------------------------------------------

const ENABLED_SKILLS_FILE = "review-skills.json";

/**
 * Read the enabled skills from `${dataDir}/review-skills.json`.
 *
 * Schema (v1): `{ version: 1, enabled: string[], repos?: { [mainFolder]: string[] } }`.
 * `enabled` names the person's own skills; `repos` names each clone's
 * repository skills under the clone's main folder (repoKeyOf). `repos` is
 * written only once a repository skill is enabled, and an older Plannotator
 * ignores it, so it still reads `enabled`. Anything that fails these checks
 * (missing/non-1 `version`, a list that is not an array of strings, or
 * unparseable JSON) is treated as nothing enabled, logged once. Absent file:
 * nothing enabled, silent.
 */
function readEnabledSkills(): EnabledSkills {
  const path = join(getPlannotatorDataDir(), ENABLED_SKILLS_FILE);
  if (!existsSync(path)) return NO_ENABLED_SKILLS;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf-8"));
  } catch (err) {
    console.error(
      `[plannotator] Ignoring malformed review-skills.json: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return NO_ENABLED_SKILLS;
  }

  if (!isRecord(parsed)) {
    console.error("[plannotator] Ignoring review-skills.json: not an object.");
    return NO_ENABLED_SKILLS;
  }
  const { version, enabled, repos } = parsed;
  if (version !== 1) {
    console.error("[plannotator] Ignoring review-skills.json: version must be 1.");
    return NO_ENABLED_SKILLS;
  }
  if (!isNameList(enabled)) {
    console.error(
      "[plannotator] Ignoring review-skills.json: `enabled` must be an array of strings.",
    );
    return NO_ENABLED_SKILLS;
  }
  const badRepos =
    "[plannotator] Ignoring review-skills.json: `repos` must map each repository folder to an array of strings.";
  if (repos !== undefined && !isRecord(repos)) {
    console.error(badRepos);
    return NO_ENABLED_SKILLS;
  }
  const repoLists = new Map<RepoKey, readonly string[]>();
  for (const [folder, names] of Object.entries(repos ?? {})) {
    if (!isNameList(names)) {
      console.error(badRepos);
      return NO_ENABLED_SKILLS;
    }
    repoLists.set(repoKey(folder), names);
  }
  return { personal: enabled, repos: repoLists };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNameList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}

function writeEnabledSkills(enabled: EnabledSkills): void {
  const dir = getPlannotatorDataDir();
  mkdirSync(dir, { recursive: true });
  const file = {
    version: 1,
    enabled: enabled.personal,
    ...(enabled.repos.size > 0 && { repos: Object.fromEntries(enabled.repos) }),
  };
  writeFileSync(join(dir, ENABLED_SKILLS_FILE), JSON.stringify(file, null, 2) + "\n");
}

/** A discovered skill plus whether it is currently enabled as a review. */
export interface CatalogSkill {
  /** The skill's review id (encodeSkillId): what the picker sends to enable it. */
  id: string;
  name: string;
  root: SkillRoot;
  origin: SkillOrigin["kind"];
  /** The tag the picker shows: `repo`, or the harness folder of the person's own skill. */
  from: SkillPlace;
  sourcePath: string;
  enabled: boolean;
}

/**
 * Every skill a review of `subject` may use, each flagged with whether it is
 * enabled as a review. Drives the "add a review" picker: the user sees all
 * their skills (and the repository's, on a local review) and turns one on.
 */
export function listAllSkills(subject: ReviewSubject): CatalogSkill[] {
  const enabled = readEnabledSkills();
  return discoverSkills(subject).map((s) => ({
    id: encodeSkillId(skillIdOf(s)),
    name: s.name,
    root: s.root,
    origin: s.origin.kind,
    from: skillPlace(s.origin, s.root),
    sourcePath: s.sourcePath,
    enabled: enabledFor(enabled, s.origin).includes(s.name),
  }));
}

/** Why a skill could not be enabled. */
export type EnableSkillError = { kind: "not-available"; id: SkillId };

/**
 * Enable the skill `id` that a review of `subject` would use, in
 * `${dataDir}/review-skills.json`: a personal skill everywhere, a repository
 * skill in its clone. Creates the file (and the data dir) if absent, keeps
 * `version: 1`, and dedupes. Returns the review ids now enabled for `subject`.
 *
 * Only a skill a review of `subject` can use is accepted, so curation never
 * points at something that is not there. A malformed existing file is replaced
 * with a clean one (it was already being ignored).
 */
export function enableReviewSkill(
  id: SkillId,
  subject: ReviewSubject,
): { ok: true; enabled: string[] } | { ok: false; error: EnableSkillError } {
  const skills = discoverSkills(subject);
  const skill = skills.find((s) => s.name === id.name && s.origin.kind === id.origin);
  if (!skill) return { ok: false, error: { kind: "not-available", id } };
  const enabled = withEnabled(readEnabledSkills(), skill.origin, skill.name);
  writeEnabledSkills(enabled);
  return { ok: true, enabled: curated(skills, enabled).map((s) => encodeSkillId(skillIdOf(s))) };
}

/** What the picker shows for an EnableSkillError. */
export function describeEnableSkillError(error: EnableSkillError): string {
  switch (error.kind) {
    case "not-available":
      return `No ${error.id.origin === "repo" ? "repository" : "personal"} skill named "${error.id.name}" is available to this review.`;
  }
}

// ---------------------------------------------------------------------------
// Load + map to ResolvedReviewProfile
// ---------------------------------------------------------------------------

/**
 * Map a discovered skill into the existing ResolvedReviewProfile contract so
 * nothing downstream learns the word "skill". The id is the skill's review id
 * (encodeSkillId) and `source` says whose it is (`"user"` or `"repo"`), so two
 * skills of one name stay apart in the review dropdown. The body is read live
 * at this call.
 *
 * Returns `null` when SKILL.md is unreadable or its body empty. A body over
 * MAX_SKILL_BODY_LEN is kept: the instructions tell the agent to read the file.
 */
export function resolveSkillProfile(skill: SkillWithOrigin): ResolvedReviewProfile | null {
  let raw: string;
  try {
    raw = readFileSync(skill.skillMdPath, "utf-8");
  } catch (err) {
    console.error(
      `[plannotator] Skipping review skill ${skill.name}: could not read ${
        skill.skillMdPath
      }: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }

  const body = stripFrontmatter(raw);
  if (!body.trim()) {
    console.error(
      `[plannotator] Skipping review skill ${skill.name}: SKILL.md body is empty.`,
    );
    return null;
  }

  // When the skill carries extra files, point the agent at the skill's real
  // directory so its relative references resolve. No copy is made — the agent
  // reads those files live, on demand, from where the skill already lives.
  // A body too long for the prompt is read the same way, whole.
  const instructions = body.length > MAX_SKILL_BODY_LEN
    ? skillFileInstructions(skill.skillMdPath, skill.sourcePath)
    : skillHasExtraFiles(skill.sourcePath)
      ? `${skillFilesPointerLine(skill.sourcePath)}\n\n${body}`
      : body;

  return {
    id: encodeSkillId(skillIdOf(skill)),
    label: skill.name,
    instructions,
    source: profileSource(skill.origin),
    sourcePath: skill.sourcePath,
  };
}

function profileSource(origin: SkillOrigin): "user" | "repo" {
  switch (origin.kind) {
    case "personal":
      return "user";
    case "repo":
      return "repo";
  }
}

/**
 * The reviews a review of `subject` offers, for `GET /api/agents/review-profiles`:
 * the built-in default, then each enabled skill. A catalog only: no SKILL.md
 * body is read here; the one picked is read at launch.
 */
export function listReviewProfiles(subject: ReviewSubject): ReviewProfilesResponse["profiles"] {
  const { id, label } = BUILTIN_DEFAULT_PROFILE;
  return [
    { id, label, source: "builtin", default: BUILTIN_DEFAULT_PROFILE.default },
    ...discoverCuratedSkills(subject).map((s) => ({
      id: encodeSkillId(skillIdOf(s)),
      label: s.name,
      source: profileSource(s.origin),
      from: skillPlace(s.origin, s.root),
      sourcePath: s.sourcePath,
    })),
  ];
}

/**
 * Discover the skills a review of `subject` may use and filter to the curated set.
 *
 * A discovered skill becomes a curated review when its name is enabled for its
 * origin: the person's own list, or its clone's list for a repository skill.
 * Enabled personal names with no personal skill here are dropped with one log
 * line. Absent/malformed curation → empty.
 */
export function discoverCuratedSkills(subject: ReviewSubject): SkillWithOrigin[] {
  const skills = discoverSkills(subject);
  const enabled = readEnabledSkills();
  for (const name of enabled.personal) {
    if (!skills.some((s) => s.name === name && s.origin.kind === "personal")) {
      console.error(
        `[plannotator] Curated review skill "${name}" is not available to this review; skipping.`,
      );
    }
  }
  return curated(skills, enabled);
}

/** The enabled ones of `skills`, in the order they were enabled; a tie keeps discovery order. */
function curated(skills: readonly SkillWithOrigin[], enabled: EnabledSkills): SkillWithOrigin[] {
  return skills
    .map((skill) => ({ skill, at: enabledFor(enabled, skill.origin).indexOf(skill.name) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)
    .map(({ skill }) => skill);
}

/**
 * Resolve the review profile a launch requested, or throw a clear error.
 *
 * The client only sends a reviewProfileId when the user picked a custom review,
 * so a non-default id that doesn't resolve is a real problem — a renamed or
 * removed skill, a stale cookie, a malformed request — not a reason to quietly
 * run the default against the wrong instructions. Explicit selection is
 * authoritative here. Absent or the reserved default id → the built-in default.
 */
export function resolveRequestedReviewProfile(
  requestedProfileId: string | undefined,
  subject: ReviewSubject,
): ResolvedReviewProfile {
  if (!requestedProfileId || requestedProfileId === BUILTIN_DEFAULT_PROFILE.id) {
    return BUILTIN_DEFAULT_PROFILE;
  }
  const skill = discoverCuratedSkills(subject).find((s) => encodeSkillId(skillIdOf(s)) === requestedProfileId);
  if (!skill) {
    throw new Error(
      `Review "${requestedProfileId}" is not available — it may have been renamed or removed. Pick another review.`,
    );
  }
  const resolved = resolveSkillProfile(skill);
  if (!resolved) {
    throw new Error(
      `Review "${skill.name}" could not be loaded — its SKILL.md is unreadable or empty. Fix the skill or pick another review.`,
    );
  }
  return resolved;
}

/**
 * Load and resolve review profiles from the curated skills + the built-in
 * default. Always returns at least `builtin:default` first.
 *
 * This is the entry the servers call (same shape as the old loader's
 * loadReviewProfiles). Bodies are read here, live — for the discovery endpoint
 * this is harmless (it only reads `id`/`label`/`source`/`sourcePath`); a future
 * catalog-only path can swap in `discoverCuratedSkills()` directly.
 */
export function loadReviewProfiles(subject: ReviewSubject): ResolvedReviewProfile[] {
  const profiles: ResolvedReviewProfile[] = [BUILTIN_DEFAULT_PROFILE];
  for (const skill of discoverCuratedSkills(subject)) {
    const profile = resolveSkillProfile(skill);
    if (profile) profiles.push(profile);
  }
  return profiles;
}
