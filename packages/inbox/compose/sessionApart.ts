/**
 * Two named sessions that would read the same in New message (one name, one agent, one project): what tells them
 * apart, said after "Claude Code · harbor" in their muted part, in To's Tip and in their spoken names. Sessions in
 * different folders of a project say the end of their folder (`folderTails`); sessions in different linked worktrees
 * of one repository (one project root) say the worktree's folder name (the sessions read's `worktree`), and one in the
 * main checkout says nothing. Sessions that read apart get nothing.
 */
import type { ComposeTarget } from './model';
import { isCloudTarget, sessionNameAfter } from './sessionNames';

/** Each folder's last names, as few as tell them all apart ("trees/fix-a", "trees/fix-b"; "harbor", "harbor-docs"). */
export function folderTails(roots: readonly string[]): Map<string, string> {
  const parts = roots.map((root) => root.split(/[\\/]/).filter(Boolean));
  const most = Math.max(...parts.map((p) => p.length));
  for (let n = 1; n <= most; n++) {
    const tails = parts.map((p) => p.slice(-n).join('/'));
    if (new Set(tails).size === roots.length || n === most) return new Map(roots.map((root, i) => [root, tails[i]!]));
  }
  return new Map();
}

/** By session: the words that tell each named session from another that would read the same. */
export function apartTails(targets: readonly ComposeTarget[], nameOf: (target: ComposeTarget) => string | null): Map<string, string> {
  const same = new Map<string, ComposeTarget[]>();
  for (const target of targets) {
    if (isCloudTarget(target)) continue;
    const name = nameOf(target);
    if (!name) continue;
    const key = `${name}\u0000${sessionNameAfter(target)}`;
    same.set(key, [...(same.get(key) ?? []), target]);
  }
  const out = new Map<string, string>();
  for (const alike of same.values()) {
    if (alike.length < 2) continue;
    const roots = [...new Set(alike.map((target) => target.project.root))];
    const byFolder = roots.length > 1 ? folderTails(roots) : null;
    for (const target of alike) {
      // The worktree only where it tells this one from another in the same folder.
      const trees = new Set(alike.filter((other) => other.project.root === target.project.root).map((other) => other.worktree ?? ''));
      const tail = [byFolder?.get(target.project.root), trees.size > 1 ? target.worktree : undefined].filter(Boolean).join(' · ');
      if (tail) out.set(target.session, tail);
    }
  }
  return out;
}
