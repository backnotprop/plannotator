/**
 * Gemini CLI and Qwen Code extension skills. Upstream: google-gemini/gemini-cli
 * (extension-manager.ts, extensionEnablement.ts), QwenLM/qwen-code (storage.ts, docs/users/features/skills.md).
 */

import { join, resolve } from "node:path";
import { type DiscoveredSkill, type SkillRoot, isDir, listSubdirs, sandboxAllows } from "./skill-dirs";
import {
  baseName,
  isRecord,
  manifestName,
  manifestSkillPaths,
  readJson,
  repositoryRoot,
  skillsAt,
  stringList,
  userHome,
} from "./plugin-skill-reads";

const slashed = (path: string) => {
  let out = path.replace(/\\/g, "/");
  if (!out.startsWith("/")) out = `/${out}`;
  if (!out.endsWith("/")) out += "/";
  return out;
};

const globToRegex = (glob: string) =>
  new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/(\/?)\*/g, "($1.*)?")}$`);

/** Whether an extension is enabled for `dir` under a parsed extension-enablement.json: the last matching rule decides, and no entry or match means enabled. */
export function extensionEnabledAt(rules: unknown, name: string, dir: string): boolean {
  if (!isRecord(rules)) return true;
  const entry = rules[name];
  if (!isRecord(entry) || !Array.isArray(entry.overrides)) return true;
  const path = slashed(dir);
  let enabled = true;
  for (const rule of entry.overrides) {
    if (typeof rule !== "string") continue;
    const disable = rule.startsWith("!");
    const pattern = disable ? rule.slice(1) : rule;
    if (globToRegex(pattern).test(path)) enabled = !disable;
  }
  return enabled;
}

/**
 * Where an installed extension's files are (a linked one's `source` from its
 * install file, else its own folder), and the folders its skills may be
 * shared from through links: for one linked or copied from a local folder
 * (type `link` or `local`), that folder and the repository holding it. A
 * copy installed from git or a release has no wider root: the folders beside
 * it are other extensions.
 */
function contentDir(installDir: string, installFile: string): { content: string; sharedRoots: string[] } {
  const metadata = readJson(join(installDir, installFile), "plugin");
  if (!isRecord(metadata) || typeof metadata.source !== "string" || !metadata.source) {
    return { content: installDir, sharedRoots: [] };
  }
  if (metadata.type !== "link" && metadata.type !== "local") return { content: installDir, sharedRoots: [] };
  const source = resolve(installDir, metadata.source);
  const repository = repositoryRoot(source);
  const sharedRoots = [source, ...(repository ? [repository] : [])];
  return { content: metadata.type === "link" ? source : installDir, sharedRoots };
}

function extensionSkills(
  extensionsDir: string,
  installFile: string,
  home: string,
  root: SkillRoot,
  describe: (installDir: string, content: string) => { name: string; skillPaths: string[] },
  nameOf: (extension: string, skillDir: string) => string,
): DiscoveredSkill[] {
  if (!sandboxAllows(extensionsDir) || !isDir(extensionsDir)) return [];
  const rules = readJson(join(extensionsDir, "extension-enablement.json"), "user");
  const out: DiscoveredSkill[] = [];
  for (const entry of listSubdirs(extensionsDir)) {
    const installDir = join(extensionsDir, entry);
    const { content, sharedRoots } = contentDir(installDir, installFile);
    const { name, skillPaths } = describe(installDir, content);
    if (!extensionEnabledAt(rules, name, home)) continue;
    out.push(...skillsAt(skillPaths, root, (skillDir) => nameOf(name, skillDir), { pluginDir: content, sharedRoots }));
  }
  return out;
}

/** Skills of enabled Gemini CLI extensions under `<home>/.gemini/extensions`, named by skill folder. */
export function geminiExtensionSkills(home: string = userHome()): DiscoveredSkill[] {
  return extensionSkills(
    join(home, ".gemini", "extensions"),
    ".gemini-extension-install.json",
    home,
    "gemini",
    (installDir, content) => ({ name: baseName(installDir), skillPaths: [join(content, "skills")] }),
    (_extension, skillDir) => baseName(skillDir),
  );
}

/** Skills of enabled Qwen Code extensions under `$QWEN_HOME` or `<home>/.qwen`, named `extension:skill`. */
export function qwenExtensionSkills(home: string = userHome()): DiscoveredSkill[] {
  const qwenHome = process.env.QWEN_HOME?.trim() || join(home, ".qwen");
  return extensionSkills(
    join(qwenHome, "extensions"),
    ".qwen-extension-install.json",
    home,
    "qwen",
    (installDir, content) => {
      const manifest = readJson(join(content, "qwen-extension.json"), "plugin");
      const declared = isRecord(manifest) ? stringList(manifest.skills) : [];
      const name = manifestName(manifest, baseName(installDir));
      return {
        name,
        skillPaths: declared.length > 0 ? manifestSkillPaths(content, declared) : [join(content, "skills")],
      };
    },
    (extension, skillDir) => `${extension}:${baseName(skillDir)}`,
  );
}
