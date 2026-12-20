/**
 * The Inbox's skill catalog (approval "inbox-skill-references"): what the
 * composers' `/` and `$` picker lists, and the SKILL.md text of a human-only
 * skill the window pastes into the person's message when they send it
 * (Option B: the window composes the body, as plan review composes its
 * feedback).
 *
 *   GET /api/inbox/skills                 → { skills: [{ name, root, description?, humanOnly, dir }] }
 *   GET /api/inbox/skills?thread=<id>     → the same, and `project_skills`: the skills in that thread's project folder
 *   GET /api/inbox/skills/content?name=…  → { skill: { name, dir, path, content, truncated, humanOnly } }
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
import { INBOX_BUILTIN_SKILL_ROOT, INBOX_REVIEW_SKILLS } from "@plannotator/core/inbox-review";
import { CREATE_ROUTINE_SKILL } from "@plannotator/core/create-routine-skill";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PICTURE_IT_SKILL } from "@plannotator/core/picture-it-skill";
import { SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { BRO_SKILL, CANVAS_SKILL, composeInboxSkillsBlock, DIAGRAM_SKILL, inboxBuiltinSkillContent, SHOW_ME_SKILL } from "@plannotator/core/inbox-skills-compose";
import { INBOX_MESSAGE_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry, SkillExportContent } from "@plannotator/core/skill-references-render";
import { listReferenceSkills, listRepoReferenceSkills, readReferenceSkillContent, type ReferenceSkillContent } from "./review-skill-loader";
import { handleReferenceSkillContent } from "./shared-handlers";
import { INBOX_CROSS_SITE_BODY, isCrossSiteRequest } from "./inbox-cross-site";
import { inboxSkillFile } from "./inbox-skill-file";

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

export function inboxSkillEntries({ codeReview, routines, swarm }: InboxCatalogOptions, discovered: DiscoverSkills): SkillCatalogEntry[] {
  let skills: ReturnType<typeof listReferenceSkills>;
  try {
    // Use the bundled instructions for Plannotator's installed copy so linked devices
    // can compose the same reply. A person's own /diagram still takes precedence.
    skills = discovered().filter((skill) => skill.name !== DIAGRAM_SKILL.name || !existsSync(join(skill.dir, ".plannotator-installed")));
  } catch {
    skills = [];
  }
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
