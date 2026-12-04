/**
 * Pi package skills, read from the `packages` list in Pi's settings.json.
 * Upstream: badlogic/pi-mono packages/coding-agent docs/packages.md,
 * src/core/package-manager.ts, src/core/pi-manifest.ts and src/utils/git.ts.
 */

import * as fs from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { baseName, isRecord, readJson, skillsAt, stringList, userHome } from "./plugin-skill-reads";
import { type DiscoveredSkill, sandboxAllows } from "./skill-dirs";

interface PackageEntry {
  source: string;
  /** An object entry's `autoload` and `skills` patterns. A plain string entry has none. */
  filter: { autoload: boolean; skills: string[] | undefined } | undefined;
}

function packageEntry(value: unknown): PackageEntry | undefined {
  if (typeof value === "string") return { source: value, filter: undefined };
  if (!isRecord(value) || typeof value.source !== "string") return undefined;
  return {
    source: value.source,
    filter: { autoload: value.autoload !== false, skills: Array.isArray(value.skills) ? stringList(value.skills) : undefined },
  };
}

function expandHome(path: string, home: string): string {
  if (path === "~") return home;
  return path.startsWith("~/") ? join(home, path.slice(2)) : path;
}

function inside(parent: string, child: string): boolean {
  return child.startsWith(parent + sep);
}

function npmRoot(spec: string, agentDir: string): string | undefined {
  const name = /^(@[^/@]+\/[^/@]+|[^/@]+)(?:@.*)?$/.exec(spec)?.[1];
  if (!name) return undefined;
  const modules = join(agentDir, "npm", "node_modules");
  const root = resolve(modules, name);
  return inside(modules, root) ? root : undefined;
}

const GIT_SOURCE = /^(?:git:|https?:\/\/|ssh:\/\/|git@[^:/]+:)/;

function gitRoot(source: string, agentDir: string): string | undefined {
  const spec = source.replace(/^git:/, "");
  const location = /^[a-z+]+:\/\//i.test(spec)
    ? /^[a-z+]+:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/i.exec(spec)
    : /^(?:[^@/:]+@)?([^:/]+)[:/](.+)$/.exec(spec);
  if (!location) return undefined;
  const [, host, rawPath] = location;
  const gitDir = join(agentDir, "git");
  const root = resolve(gitDir, host, rawPath.replace(/@[^/@]*$/, "").replace(/\.git$/, ""));
  return inside(gitDir, root) ? root : undefined;
}

function packageRoot(source: string, agentDir: string, home: string): string | undefined {
  if (source.startsWith("npm:")) return npmRoot(source.slice(4), agentDir);
  if (GIT_SOURCE.test(source)) return gitRoot(source, agentDir);
  return resolve(agentDir, expandHome(source, home));
}

function expand(root: string, pattern: string): string[] {
  if (!/[*?]/.test(pattern)) return [resolve(root, pattern)];
  if (typeof fs.globSync !== "function" || !sandboxAllows(root)) return [];
  try {
    return fs
      .globSync(pattern, { cwd: root })
      .filter((match) => !match.split(/[\\/]/).some((segment) => segment !== ".." && segment.startsWith(".")))
      .map((match) => resolve(root, match));
  } catch (err) {
    console.error(`[plannotator] Could not expand ${pattern} in ${root}: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

const RESOURCE_FIELDS = ["extensions", "skills", "prompts", "themes"];

/** A resource field of `pi` in package.json counts only as a list of strings, as Pi reads it. */
function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? value : undefined;
}

const withoutBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

function readManifest(root: string): { skills: string[] | undefined; listsResources: boolean } {
  const pkg = readJson(join(root, "package.json"), withoutBom);
  const pi = isRecord(pkg) && isRecord(pkg.pi) ? pkg.pi : undefined;
  if (!pi) return { skills: undefined, listsResources: false };
  return { skills: stringArray(pi.skills), listsResources: RESOURCE_FIELDS.some((field) => stringArray(pi[field]) !== undefined) };
}

const OVERRIDE = /^[!+-]/;
const GLOB_TOKENS = new Map([["**/", "(?:.*/)?"], ["**", ".*"], ["*", "[^/]*"], ["?", "[^/]"]]);

/** A minimatch-style glob as a regex: `*` and `?` stay inside one path segment, `**` crosses them. */
function globRegex(pattern: string): RegExp {
  const source = pattern
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => GLOB_TOKENS.get(part) ?? part.replace(/[.+^${}()|[\]\\]/g, "\\$&"))
    .join("");
  return new RegExp(`^${source}$`);
}

const posix = (path: string) => path.replace(/\\/g, "/");

/**
 * Whether a pattern matches a skill folder, as Pi matches its SKILL.md: an exact
 * pattern equals its path relative to the package or its absolute path (of the
 * folder or the SKILL.md), a glob may also match the folder's own name.
 */
function matches(root: string, dir: string, pattern: string, exact: boolean): boolean {
  const target = posix(pattern).replace(/^\.\//, "");
  const file = join(dir, "SKILL.md");
  const paths = [relative(root, file), file, relative(root, dir), dir].map(posix);
  if (exact) return paths.includes(target);
  const regex = globRegex(target);
  return [...paths, "SKILL.md", baseName(dir)].some((path) => regex.test(path));
}

/** Pi's `applyPatterns`: plain patterns narrow (none keeps all), `!` excludes, `+` forces in and `-` forces out by exact path. */
function applyPatterns(root: string, skills: DiscoveredSkill[], patterns: string[]): DiscoveredSkill[] {
  const marked = (mark: string) => patterns.filter((p) => p.startsWith(mark)).map((p) => p.slice(1));
  const includes = patterns.filter((p) => !OVERRIDE.test(p));
  const [excludes, forceIn, forceOut] = [marked("!"), marked("+"), marked("-")];
  return skills.filter(({ sourcePath: dir }) => {
    if (forceOut.some((p) => matches(root, dir, p, true))) return false;
    if (forceIn.some((p) => matches(root, dir, p, true))) return true;
    const included = includes.length === 0 || includes.some((p) => matches(root, dir, p, false));
    return included && !excludes.some((p) => matches(root, dir, p, false));
  });
}

/** Pi's `autoload: false`: only the skills a pattern names load, the last matching pattern deciding. */
function applyListedOnly(root: string, skills: DiscoveredSkill[], patterns: string[]): DiscoveredSkill[] {
  return skills.filter(({ sourcePath: dir }) => {
    let enabled = false;
    for (const pattern of patterns) {
      const target = OVERRIDE.test(pattern) ? pattern.slice(1) : pattern;
      if (matches(root, dir, target, /^[+-]/.test(pattern))) enabled = !/^[!-]/.test(pattern);
    }
    return enabled;
  });
}

const piSkillsAt = (paths: string[]) => skillsAt(paths, "pi", baseName);

function manifestSkills(root: string, entries: string[]): DiscoveredSkill[] {
  const paths = entries.filter((e) => !OVERRIDE.test(e)).flatMap((e) => expand(root, e));
  return applyPatterns(root, piSkillsAt(paths), entries.filter((e) => OVERRIDE.test(e)));
}

const conventionSkills = (root: string) => piSkillsAt([join(root, "skills")]);

/** One package's skills, following Pi's `collectPackageResources` for the skills type. */
function packageSkills(root: string, filter: PackageEntry["filter"]): DiscoveredSkill[] {
  const manifest = readManifest(root);
  if (!filter) return manifest.listsResources ? manifestSkills(root, manifest.skills ?? []) : conventionSkills(root);
  const declared = () => (manifest.skills?.length ? manifestSkills(root, manifest.skills) : conventionSkills(root));
  if (!filter.autoload) return filter.skills?.length ? applyListedOnly(root, declared(), filter.skills) : [];
  if (filter.skills === undefined) {
    return manifest.skills !== undefined ? manifestSkills(root, manifest.skills) : conventionSkills(root);
  }
  return filter.skills.length > 0 ? applyPatterns(root, declared(), filter.skills) : [];
}

/** Skills from the packages in Pi's settings.json, named by their folder (invoked as `/skill:<name>`). */
export function piPackageSkills(home: string = userHome()): DiscoveredSkill[] {
  const configured = process.env.PI_CODING_AGENT_DIR?.trim();
  const agentDir = configured ? resolve(expandHome(configured, home)) : join(home, ".pi", "agent");
  const settings = readJson(join(agentDir, "settings.json"));
  if (!isRecord(settings) || !Array.isArray(settings.packages)) return [];

  const seen = new Set<string>();
  const out: DiscoveredSkill[] = [];
  for (const raw of settings.packages) {
    const entry = packageEntry(raw);
    const root = entry && packageRoot(entry.source, agentDir, home);
    if (!entry || !root) continue;
    for (const skill of packageSkills(root, entry.filter)) {
      if (seen.has(skill.sourcePath)) continue;
      seen.add(skill.sourcePath);
      out.push(skill);
    }
  }
  return out;
}
