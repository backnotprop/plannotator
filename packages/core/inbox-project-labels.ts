/**
 * A project's name as the Inbox shows it, ONE rule for the window and the server (the owner, 2026-11-02:
 * the window said "appnotes" while agents, search and `plannotator inbox projects` said "main"). The server
 * (`inboxProjectLabels` in packages/shared/inbox/project-name.ts) names every stored project with it, the
 * window (`shortProjectNames` in packages/inbox/projectLabels.ts) the projects on screen; only the set
 * differs. Owner's picks: just the folder's name, with parent folders only when two projects share that name
 * (2026-10-29), as many as it takes to tell them apart, as a path ("work/api", "~/api"; 2026-12-27); a checkout
 * in a `worktrees` folder reads as its repository (`labelPath`). Pure.
 */

import { inboxProjectDisplayName } from './inbox-types';

/** The parts of a path, either separator, without empty ones. */
function segments(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part.length > 0);
}

/** How two folder names compare for "the same name": as a person reads them. */
function sameKey(name: string): string {
  return name.normalize('NFC').toLocaleLowerCase();
}

/** What the window names a project by: its folder, or the name the person gave it (`display_name`). */
export type LabeledProject = { id: string; root: string; name: string; display_name?: unknown };

/** The folders that hold a repository's checkouts (Workspaces' `<repo>/worktrees/<branch>`). */
const CHECKOUTS = new Set(['worktrees', '.worktrees']);

/**
 * The path the window names a project by. A checkout in a `worktrees` (or
 * `.worktrees`) folder is named for its repository, the folder above that
 * (owner's pick, 2026-10-29: `~/workspaces/projects/appnotes/worktrees/main`
 * reads "appnotes"), so the checkout's folder and `worktrees` drop out of the
 * name and of the parents a clash adds. `checkout` keeps the dropped folder.
 */
export function labelPath(root: string): { parts: string[]; checkout: string | null } {
  const parts = segments(root);
  if (parts.length < 3 || !CHECKOUTS.has(sameKey(parts[parts.length - 2]!))) return { parts, checkout: null };
  // A dot-folder holds tools' checkouts (Claude Code's `<repo>/.claude/worktrees/agent-…`): the repository is above it.
  let repo = parts.length - 3;
  while (repo >= 0 && parts[repo]!.startsWith('.')) repo -= 1;
  // No repository above, or `worktrees` sits in a home folder (`/Users/<x>`, `/home/<x>`, `C:\Users\<x>`): an ordinary folder.
  const home = repo >= 1 && ['users', 'home'].includes(sameKey(parts[repo - 1]!)) && (repo === 1 || (repo === 2 && parts[0]!.endsWith(':')));
  if (repo < 0 || home) return { parts, checkout: null };
  return { parts: parts.slice(0, repo + 1), checkout: parts[parts.length - 1]!.normalize('NFC') };
}

/**
 * Where a home folder ends in `parts` (`/Users/<x>`, `/home/<x>`, `<drive>:\\Users\\<x>`): the index of `<x>`, or
 * -1. The parents a clash adds never spell it out: from there up they read "~".
 */
function homeAt(parts: readonly string[]): number {
  const at = parts[0]?.endsWith(':') ? 1 : 0;
  if (parts.length <= at + 1 || !['users', 'home'].includes(sameKey(parts[at]!))) return -1;
  // macOS's shared folder is no one's home.
  return sameKey(parts[at + 1]!) === 'shared' ? -1 : at + 1;
}

/**
 * Each project's name by id, for the projects given (the ones on screen): its
 * folder's name (its repository's, for a checkout in `worktrees`: `labelPath`),
 * with the fewest parent folders that tell it apart from the other places of
 * that name. A place is one folder: a repository, the plain folder its
 * checkouts sit in (Workspaces' `appnotes` beside `appnotes/worktrees/main`),
 * and its checkouts share one, so their parents never tell them apart. Within
 * a place the checkout does ("appnotes · main", "appnotes · fix"); the folder
 * itself reads its bare name ("appnotes"). The parents are the shortest suffix
 * that differs for that project, normally one folder ("projects/appnotes"),
 * and a home folder in them reads "~" ("~/api" beside "work/api"), unless
 * that would make two names the same. A parent that only repeats the name is left out ("web" for `web/web`,
 * beside "work/web"). A project whose root has no last
 * segment (a filesystem root) keeps `name`. A project the person renamed
 * (`display_name`) reads that name as it is, and takes no part in clashes.
 */
export function shortProjectNames(projects: readonly LabeledProject[]): Map<string, string> {
  const base = new Map<string, { parts: string[]; name: string; checkout: string | null }>();
  const out = new Map<string, string>();
  for (const project of projects) {
    const given = inboxProjectDisplayName(project);
    if (given !== null) {
      out.set(project.id, given);
      continue;
    }
    const { parts, checkout } = labelPath(project.root);
    const last = parts[parts.length - 1];
    base.set(project.id, { parts, checkout, name: last ? last.normalize('NFC') : project.name });
  }
  const groups = new Map<string, string[]>();
  for (const [id, { name }] of base) groups.set(sameKey(name), [...(groups.get(sameKey(name)) ?? []), id]);
  for (const ids of groups.values()) {
    if (ids.length === 1) {
      out.set(ids[0]!, base.get(ids[0]!)!.name);
      continue;
    }
    // One entry per place (folder): the projects there, told apart by their checkout only.
    const places = new Map<string, string[]>();
    for (const id of ids) {
      const key = sameKey(base.get(id)!.parts.join('/'));
      places.set(key, [...(places.get(key) ?? []), id]);
    }
    const parents = new Map<string, string>();
    if (places.size > 1) {
      const heads = [...places.values()].map((members) => base.get(members[0]!)!.parts);
      // A place's parents `depth` folders up, as written, and as compared.
      const parentsOf = (parts: readonly string[], depth: number) => parts.slice(Math.max(0, parts.length - 1 - depth), parts.length - 1);
      const raw = heads.map((parts) => {
        // The shortest suffix of parents no other place of the name shares (at its whole path, when none is shorter).
        let depth = 1;
        const differs = (d: number) => heads.every((other) => other === parts || sameKey(parentsOf(other, d).join('/')) !== sameKey(parentsOf(parts, d).join('/')));
        while (depth < parts.length - 1 && !differs(depth)) depth += 1;
        return { parts, shown: parentsOf(parts, depth) };
      });
      // A home folder spelled out ("Users/sam/…") reads "~", unless two places would then read the same.
      const tilde = raw.map(({ parts, shown }) => {
        const home = homeAt(parts);
        const from = parts.length - 1 - shown.length;
        return home >= 0 && home < parts.length - 1 && from <= home ? ['~', ...parts.slice(home + 1, parts.length - 1)].join('/') : shown.join('/');
      });
      const plain = raw.map(({ shown }) => shown.join('/'));
      const readable = new Set(tilde.map(sameKey)).size === tilde.length ? tilde : plain;
      [...places.values()].forEach((members, index) => {
        for (const id of members) parents.set(id, readable[index]!);
      });
    }
    // A repository in a folder of its own name says it once ("web", not "web/web"), unless another place, a folder
    // with nothing above it (`/web`), already reads the bare name.
    const bare = [...parents.values()].includes('');
    for (const [id, where] of bare ? [] : [...parents]) if (sameKey(where) === sameKey(base.get(id)!.name)) parents.delete(id);
    for (const members of places.values()) {
      for (const id of members) {
        const { name, checkout } = base.get(id)!;
        const where = parents.get(id);
        // Only another project in the same place needs the checkout named.
        const own = members.length > 1 && checkout !== null ? ` · ${checkout}` : '';
        out.set(id, `${where ? `${where}/${name}` : name}${own}`);
      }
    }
  }
  return out;
}

/**
 * A shown name in its parts: the parent folders before the last "/", the folder's own name, and what follows it
 * (" · agent-1", " · Laptop"). An older Inbox writes the parent there too ("api · work"). A name the person gave is
 * read the same way ("web/app" is "app"), so its parts depend on its text alone; a "/" beside a space splits nothing.
 */
export function projectNameParts(label: string): { parents: string | null; own: string; rest: string } {
  const at = label.indexOf(' · ');
  const path = at > 0 ? label.slice(0, at) : label;
  const rest = label.slice(path.length);
  const cut = /^(.*\S)\/(\S[^/]*)$/su.exec(path);
  return cut ? { parents: cut[1]!, own: cut[2]!, rest } : { parents: null, own: path, rest };
}

const BY_NAME = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** Projects A to Z by the folder's own name, so "work/api" stands right after "api". */
export function compareProjectNames(a: string, b: string): number {
  const [x, y] = [projectNameParts(a), projectNameParts(b)];
  return BY_NAME.compare(x.own, y.own) || BY_NAME.compare(x.parents ?? '', y.parents ?? '') || BY_NAME.compare(x.rest, y.rest);
}

/**
 * Whether `said`, typed or saved, names the project shown as `name`: that name, or how it read until 2026-12-27, the
 * parent last ("api · work" for "work/api", "web · web" for "web").
 */
export function namesProject(said: string, name: string): boolean {
  const { parents, own, rest } = projectNameParts(name);
  return [name, `${own} · ${parents ?? own}${rest}`].some((as) => sameKey(as) === sameKey(said));
}
