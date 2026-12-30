/**
 * The Inbox's skill catalog (approval "inbox-skill-references"): what the
 * composers' `/` and `$` picker lists, and the SKILL.md text of a human-only
 * skill the window pastes into the person's message when they send it
 * (Option B: the window composes the body, as plan review composes its
 * feedback).
 *
 *   GET /api/inbox/skills                 → { skills: [{ name, root, description?, humanOnly, dir }] }
 *   GET /api/inbox/skills?thread=<id>     → the same, and `project_skills`: the skills in that thread's project folder
 *   GET /api/inbox/skills?project=… (or session or folder) → `project_skills` for a New thread destination
 *   GET /api/inbox/skills/content?name=…  → { skill: { name, dir, path, content, truncated, humanOnly } }
 *       A thread or New thread destination query limits content to that project's human-only skills.
 *   GET /api/inbox/skills/file?name=…     → one skill's SKILL.md for the person to read (inbox-skill-file.ts)
 *
 * The same discovery and the same answers as plan review's `/api/skills` and
 * `/api/skills/content` (`handleReferenceSkills`, `handleReferenceSkillContent`):
 * the global skill folders (`~/.claude/skills` or `$CLAUDE_CONFIG_DIR`,
 * `$CODEX_HOME/skills`, OpenCode's config `skills`, `~/.agents/skills`,
 * `$XDG_CONFIG_HOME/agents/skills`) and the skills of user-installed harness
 * plugins (plugin-skills.ts), read fresh on every request; a content name is matched
 * against discovered skills and never used as a path; a body is capped at
 * 20,000 characters.
 *
 * Read routes: the loopback window and the owner over the tailnet, like every
 * other read; another site is refused (`403 cross_origin`), because the
 * answers name folders on this computer. The phone's device door carries both
 * (contract 7.46, 7.47). Agents never use these: MCP has no skills field.
 *
 * `?thread=<id>` (#3112): `project_skills` lists the skills of the thread's project folder on this computer, where its
 * agent runs (`.claude/skills`, `.agents/skills`; the folders code review trusts in a local review,
 * `listRepoReferenceSkills`). A linked machine's thread is asked through its forward, so they come from that machine;
 * an older Inbox answers without the field. A thread this Inbox does not hold, or a folder that is gone, gives none.
 */
import { askFolders } from "@plannotator/shared/inbox/folder-asks";
import { INBOX_BUILTIN_SKILL_ROOT, INBOX_REVIEW_SKILLS } from "@plannotator/core/inbox-review";
import { CREATE_ROUTINE_SKILL } from "@plannotator/core/create-routine-skill";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { PICTURE_IT_SKILL } from "@plannotator/core/picture-it-skill";
import { SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { BRO_SKILL, CANVAS_SKILL, composeInboxSkillsBlock, DIAGRAM_SKILL, inboxBuiltinSkillContent, SHOW_ME_SKILL } from "@plannotator/core/inbox-skills-compose";
import { INBOX_MESSAGE_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry, SkillExportContent } from "@plannotator/core/skill-references-render";
import {
  listReferenceSkills,
  listReferenceSkillsAsync,
  listRepoReferenceSkills,
  listRepoReferenceSkillsAsync,
  readReferenceSkillContent,
  readReferenceSkillContentAsync,
  type ReferenceSkill,
  type ReferenceSkillContent,
} from "./review-skill-loader";
import { handleReferenceSkillContent } from "./shared-handlers";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest } from "./inbox-cross-site";
import { perfPhase } from "./inbox-perf";
import { inboxSkillFile, inboxSkillFileAsync } from "./inbox-skill-file";

export const INBOX_SKILLS_PATH = "/api/inbox/skills";
export const INBOX_SKILL_CONTENT_PATH = "/api/inbox/skills/content";
/** One skill's SKILL.md for the person to read (inbox-skill-file.ts). */
export const INBOX_SKILL_FILE_PATH = "/api/inbox/skills/file";

function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Content-Type-Options", "nosniff");
  return res;
}

interface InboxCatalogOptions {
  codeReview?: boolean;
  routines?: boolean;
  swarm?: boolean;
}

type DiscoverSkills = () => ReturnType<typeof listReferenceSkills>;

/**
 * The catalog with Plannotator's own review skills first (code review in the
 * Inbox, approval "inbox-code-review-direction"), while the person has Code
 * review on: `root: "plannotator"` (the list's "Plannotator"), human-only so
 * the window pastes their instructions into the reply that names one, and no
 * folder (the window carries their text, `@plannotator/core/inbox-review`).
 * A skill of the person's own with the same name wins: the built-in is left
 * out. `/create-routine` is offered while Routines are on. `/picture-it` always, first, then `/canvas`, then `/diagram`, `/bro` and `/show-me`.
 */
export function inboxSkillCatalog(options: InboxCatalogOptions, discovered?: DiscoverSkills): Response;
/** Older callers pass the review and routines switches positionally. */
export function inboxSkillCatalog(codeReview: boolean, discovered?: DiscoverSkills, routines?: boolean): Response;
export function inboxSkillCatalog(options: InboxCatalogOptions | boolean, discovered: DiscoverSkills = listReferenceSkills, routines = false): Response {
  const switches = typeof options === "boolean" ? { codeReview: options, routines } : options;
  return Response.json({ skills: inboxSkillEntries(switches, discovered) });
}

function mergeBuiltinSkills({ codeReview, routines, swarm }: InboxCatalogOptions, skills: readonly ReferenceSkill[]): SkillCatalogEntry[] {
  const own = new Set(skills.map((skill) => skill.name));
  // `/create-routine` (packages/core/create-routine-skill.ts) while Routines are on. `/canvas` always: the window
  // offers it only on a thread whose canvas is available (packages/inbox/skills.ts `inboxSkillFilter`).
  // `/swarm` (packages/core/swarm-skill.ts) while the experimental switch `swarm` is on: the Swarm badge puts it in the words.
  const offered = [PICTURE_IT_SKILL, CANVAS_SKILL, DIAGRAM_SKILL, BRO_SKILL, SHOW_ME_SKILL, ...(swarm ? [SWARM_SKILL] : []), ...(codeReview ? INBOX_REVIEW_SKILLS : []), ...(routines ? [CREATE_ROUTINE_SKILL] : [])];
  const builtins = offered.filter((skill) => !own.has(skill.name)).map((skill) => ({
    name: skill.name,
    root: INBOX_BUILTIN_SKILL_ROOT as SkillCatalogEntry["root"],
    description: skill.description,
    humanOnly: true,
  }));
  return [...builtins, ...skills];
}

export function inboxSkillEntries(options: InboxCatalogOptions, discovered: DiscoverSkills): SkillCatalogEntry[] {
  let skills: ReturnType<typeof listReferenceSkills>;
  try {
    // Use the bundled instructions for Plannotator's installed copy so linked devices
    // can compose the same reply. A person's own /diagram still takes precedence.
    skills = discovered().filter((skill) => skill.name !== DIAGRAM_SKILL.name || !existsSync(join(skill.dir, ".plannotator-installed")));
  } catch {
    skills = [];
  }
  return mergeBuiltinSkills(options, skills);
}

async function filterInstalledDiagramAsync(skills: ReferenceSkill[]): Promise<ReferenceSkill[]> {
  const out: ReferenceSkill[] = [];
  for (const skill of skills) {
    if (skill.name === DIAGRAM_SKILL.name) {
      try {
        await access(join(skill.dir, ".plannotator-installed"));
        continue;
      } catch {
        // Not Plannotator's installed copy: the person's own /diagram takes precedence.
      }
    }
    out.push(skill);
  }
  return out;
}

export interface InboxSkillSwitches {
  codeReview: boolean;
  routines: boolean;
  diagrams: boolean;
  swarm?: boolean;
}

export function inboxSkillsBlockFor(
  names: readonly string[],
  switches: InboxSkillSwitches,
  sources: { discovered: () => ReturnType<typeof listReferenceSkills>; read: (name: string) => ReferenceSkillContent | null } = { discovered: listReferenceSkills, read: readReferenceSkillContent },
): string {
  const catalog = inboxSkillEntries(switches, sources.discovered);
  const refs = names.flatMap((name) => catalog.find((entry) => entry.name === name) ?? []);
  const contents = new Map<string, SkillExportContent>();
  for (const ref of refs) {
    if (!ref.humanOnly) continue;
    const read = ref.root === INBOX_BUILTIN_SKILL_ROOT ? inboxBuiltinSkillContent(ref, switches.diagrams) : sources.read(ref.name);
    if (read?.content) contents.set(ref.name, { content: read.content, truncated: read.truncated, dir: read.dir, path: read.path });
  }
  return composeInboxSkillsBlock(refs, contents, INBOX_MESSAGE_SKILL_AUDIENCE);
}

/** The answer for a skills path, or null for any other path. `codeReview`, `routines`, `swarm`, `diagrams`: the person's switches. */
export function inboxSkillsRoute(
  req: Request,
  url: URL,
  options: {
    codeReview?: boolean;
    routines?: boolean;
    swarm?: boolean;
    diagrams?: boolean;
    discovered?: () => ReturnType<typeof listReferenceSkills>;
    /** The project folder of a thread this Inbox holds, else null. */
    threadRoot?: (threadId: string) => string | null;
  } = {},
): Response | null {
  if (url.pathname !== INBOX_SKILLS_PATH && url.pathname !== INBOX_SKILL_CONTENT_PATH && url.pathname !== INBOX_SKILL_FILE_PATH) return null;
  if (req.method !== "GET") return noStore(Response.json({ error: "Use GET." }, { status: 405 }));
  if (isCrossSiteRequest(req)) return noStore(Response.json(INBOX_CROSS_SITE_BODY, { status: 403 }));
  if (url.pathname === INBOX_SKILL_FILE_PATH) {
    // Every built-in, whatever the switches say today: its text ships here, and a reply sent while one was on names it.
    // Not `/swarm` while Swarm is off (hidden): a reply that named it opens the copy it carried (data/skillFile.ts).
    const catalog = inboxSkillEntries({ codeReview: true, routines: true, swarm: options.swarm === true }, options.discovered ?? listReferenceSkills);
    return noStore(Response.json(inboxSkillFile(url.searchParams.get("name") ?? "", catalog, options.diagrams !== false)));
  }
  if (url.pathname === INBOX_SKILL_CONTENT_PATH) return noStore(handleReferenceSkillContent(req));
  const switches = { codeReview: options.codeReview === true, routines: options.routines === true, swarm: options.swarm === true };
  const thread = url.searchParams.get("thread");
  if (thread === null) return noStore(inboxSkillCatalog(switches));
  const root = options.threadRoot?.(thread) ?? null;
  let project: ReturnType<typeof listRepoReferenceSkills> = [];
  try {
    project = root ? listRepoReferenceSkills(root) : [];
  } catch {}
  return noStore(Response.json({ skills: inboxSkillEntries(switches, listReferenceSkills), project_skills: project }));
}

// ---------------------------------------------------------------------------
// Non-blocking TTL + stale-while-revalidate skill cache for the Inbox server
// ---------------------------------------------------------------------------

/** How long a discovered skill list stays fresh before a background refresh runs. */
export const INBOX_SKILLS_CACHE_TTL_MS = 60_000;
/** Max per-project skill entries held in memory (LRU). */
const INBOX_SKILLS_REPO_CACHE_LIMIT = 64;
/** Delay before warming the global skill catalog quietly after server startup. */
const INBOX_SKILLS_WARM_DELAY_MS = 2_000;

function skillEnvKey(): string {
  return [
    process.env.HOME ?? "",
    process.env.CLAUDE_CONFIG_DIR ?? "",
    process.env.CODEX_HOME ?? "",
    process.env.XDG_CONFIG_HOME ?? "",
    process.env.OPENCODE_CONFIG_DIR ?? "",
    process.env.QWEN_HOME ?? "",
    process.env.PLANNOTATOR_TEST_SANDBOX ?? "",
  ].join("\0");
}

interface CacheEntry {
  at: number;
  skills: ReferenceSkill[];
}

export interface InboxSkillsCache {
  /** Global personal + plugin skills (Plannotator's installed `/diagram` already filtered). */
  getGlobal(): Promise<ReferenceSkill[]>;
  /** Project skills in `repo` (`.claude/skills` and `.agents/skills` only). */
  getRepo(repo: string): Promise<ReferenceSkill[]>;
  /** Start a quiet background warm of the global catalog now (never throws). */
  warm(): void;
  /** Schedule a quiet background warm after startup settles; cancelled by `stop()`. */
  scheduleWarm(delayMs?: number): void;
  /** Drop cached entries and cancel any scheduled warm timer. */
  stop(): void;
}

export function createInboxSkillsCache(options: {
  ttlMs?: number;
  repoLimit?: number;
  warmDelayMs?: number;
  now?: () => number;
  discoverGlobal?: () => Promise<ReferenceSkill[]>;
  discoverRepo?: (repo: string) => Promise<ReferenceSkill[]>;
} = {}): InboxSkillsCache {
  const ttlMs = options.ttlMs ?? INBOX_SKILLS_CACHE_TTL_MS;
  const repoLimit = options.repoLimit ?? INBOX_SKILLS_REPO_CACHE_LIMIT;
  const warmDelayMs = options.warmDelayMs ?? INBOX_SKILLS_WARM_DELAY_MS;
  const now = options.now ?? Date.now;
  const discoverGlobal = options.discoverGlobal ?? listReferenceSkillsAsync;
  const discoverRepo = options.discoverRepo ?? listRepoReferenceSkillsAsync;

  let globalEntry: { envKey: string; entry: CacheEntry } | null = null;
  let globalInflight: { envKey: string; promise: Promise<ReferenceSkill[]> } | null = null;

  const repoEntries = new Map<string, CacheEntry>();
  const repoInflight = new Map<string, Promise<ReferenceSkill[]>>();

  let warmTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  function refreshGlobal(envKey: string): Promise<ReferenceSkill[]> {
    if (globalInflight && globalInflight.envKey === envKey) return globalInflight.promise;
    const promise = (async () => {
      try {
        const discovered = await filterInstalledDiagramAsync(await discoverGlobal());
        if (!stopped && skillEnvKey() === envKey) {
          globalEntry = { envKey, entry: { at: now(), skills: discovered } };
        }
        return discovered;
      } catch {
        return globalEntry?.envKey === envKey ? globalEntry.entry.skills : [];
      }
    })();
    const entry = { envKey, promise };
    globalInflight = entry;
    void promise.finally(() => {
      if (globalInflight === entry) globalInflight = null;
    });
    return promise;
  }

  function refreshRepo(key: string, repo: string): Promise<ReferenceSkill[]> {
    const existing = repoInflight.get(key);
    if (existing) return existing;
    const promise = (async () => {
      try {
        if (await askFolders([repo])) return repoEntries.get(key)?.skills ?? [];
        const discovered = await discoverRepo(repo);
        if (!stopped) {
          repoEntries.delete(key);
          repoEntries.set(key, { at: now(), skills: discovered });
          while (repoEntries.size > repoLimit) {
            const oldest = repoEntries.keys().next().value;
            if (oldest === undefined) break;
            repoEntries.delete(oldest);
          }
        }
        return discovered;
      } catch {
        return repoEntries.get(key)?.skills ?? [];
      }
    })();
    repoInflight.set(key, promise);
    void promise.finally(() => {
      if (repoInflight.get(key) === promise) repoInflight.delete(key);
    });
    return promise;
  }

  return {
    getGlobal(): Promise<ReferenceSkill[]> {
      const envKey = skillEnvKey();
      if (globalEntry && globalEntry.envKey === envKey) {
        if (now() - globalEntry.entry.at >= ttlMs && !stopped) {
          void refreshGlobal(envKey);
        }
        return Promise.resolve(globalEntry.entry.skills);
      }
      return refreshGlobal(envKey);
    },
    getRepo(repo: string): Promise<ReferenceSkill[]> {
      const key = `${skillEnvKey()}\0${repo}`;
      const hit = repoEntries.get(key);
      if (hit) {
        // Touch LRU order.
        repoEntries.delete(key);
        repoEntries.set(key, hit);
        if (now() - hit.at >= ttlMs && !stopped) {
          void refreshRepo(key, repo);
        }
        return Promise.resolve(hit.skills);
      }
      return refreshRepo(key, repo);
    },
    warm(): void {
      if (stopped) return;
      void refreshGlobal(skillEnvKey());
    },
    scheduleWarm(delayMs = warmDelayMs): void {
      if (stopped || warmTimer !== null) return;
      warmTimer = setTimeout(() => {
        warmTimer = null;
        if (!stopped) void refreshGlobal(skillEnvKey());
      }, delayMs);
      (warmTimer as { unref?: () => void }).unref?.();
    },
    stop(): void {
      stopped = true;
      if (warmTimer !== null) {
        clearTimeout(warmTimer);
        warmTimer = null;
      }
      globalEntry = null;
      globalInflight = null;
      repoEntries.clear();
      repoInflight.clear();
    },
  };
}

/**
 * Non-blocking async handler for `/api/inbox/skills*`, backed by `cache`
 * (TTL + stale-while-revalidate + async fs discovery) and attributed under
 * `perfPhase("skills")` so event-loop stall telemetry never misattributes it.
 */
export async function inboxSkillsRouteAsync(
  req: Request,
  url: URL,
  options: {
    codeReview?: boolean;
    routines?: boolean;
    swarm?: boolean;
    diagrams?: boolean;
    cache?: InboxSkillsCache;
    /** The project folder of a thread this Inbox holds, else null. */
    threadRoot?: (threadId: string) => string | null;
    /** Resolve a New thread destination on the Inbox that owns it. */
    composeRoot?: (query: URLSearchParams) => Promise<string | null>;
  } = {},
): Promise<Response | null> {
  if (url.pathname !== INBOX_SKILLS_PATH && url.pathname !== INBOX_SKILL_CONTENT_PATH && url.pathname !== INBOX_SKILL_FILE_PATH) return null;
  if (req.method !== "GET") return noStore(Response.json({ error: "Use GET." }, { status: 405 }));
  if (isCrossSiteRequest(req)) return noStore(Response.json(INBOX_CROSS_SITE_BODY, { status: 403 }));

  const readGlobal = () => (options.cache ? options.cache.getGlobal() : listReferenceSkillsAsync().then(filterInstalledDiagramAsync));
  const readRepo = (root: string) => (options.cache ? options.cache.getRepo(root) : listRepoReferenceSkillsAsync(root));

  if (url.pathname === INBOX_SKILL_FILE_PATH) {
    const own = await readGlobal();
    const catalog = perfPhase("skills", () => mergeBuiltinSkills({ codeReview: true, routines: true, swarm: options.swarm === true }, own));
    const file = await inboxSkillFileAsync(url.searchParams.get("name") ?? "", catalog, options.diagrams !== false);
    return perfPhase("skills", () => noStore(Response.json(file)));
  }

  const query = url.searchParams;
  const thread = query.get("thread");
  const composeScoped = ["project", "session", "folder"].some((key) => query.has(key));
  const scoped = thread !== null || composeScoped;
  const scopeRoot = async () => composeScoped
    ? (await options.composeRoot?.(query).catch(() => null)) ?? null
    : perfPhase("skills", () => thread ? options.threadRoot?.(thread) ?? null : null);
  if (url.pathname === INBOX_SKILL_CONTENT_PATH) {
    try {
      const name = query.get("name") ?? "";
      const repo = scoped ? await scopeRoot() : null;
      const skill = scoped
        ? repo && !(await askFolders([repo])) ? await readReferenceSkillContentAsync(name, repo) : null
        : await readReferenceSkillContentAsync(name);
      return perfPhase("skills", () =>
        noStore(skill && (!scoped || skill.humanOnly) ? Response.json({ skill }) : Response.json({ error: "Skill not found" }, { status: 404 })),
      );
    } catch (err) {
      console.error(`[plannotator] Skill content failed: ${err instanceof Error ? err.message : String(err)}`);
      return noStore(Response.json({ error: "Skill content failed" }, { status: 500 }));
    }
  }

  const switches = { codeReview: options.codeReview === true, routines: options.routines === true, swarm: options.swarm === true };
  if (!scoped) {
    const own = await readGlobal();
    return perfPhase("skills", () => noStore(Response.json({ skills: mergeBuiltinSkills(switches, own) })));
  }

  const root = await scopeRoot();
  if (query.get("project_only") === "1") {
    let project: ReferenceSkill[] = [];
    try {
      project = root ? await readRepo(root) : [];
    } catch {}
    return perfPhase("skills", () => noStore(Response.json({ project_skills: project })));
  }

  const [own, project] = await Promise.all([
    readGlobal(),
    root ? readRepo(root).catch(() => [] as ReferenceSkill[]) : Promise.resolve([] as ReferenceSkill[]),
  ]);
  return perfPhase("skills", () => noStore(Response.json({ skills: mergeBuiltinSkills(switches, own), project_skills: project })));
}
