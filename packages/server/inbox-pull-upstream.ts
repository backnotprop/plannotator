/**
 * "Repos you forked: only mine" (Settings → Reviews → Pull requests; config.json `inboxUpstreamOnlyMine`, off by
 * default). A clone of the person's fork whose `gh repo set-default` is the original repository has the original as
 * its project's repository (inbox-repos.ts), so the Others search lists every open PR of it, and those PRs fill the
 * Others ceiling and the board. On, such a repository is left out of the Others search, the board's only read of other
 * people's PRs there. The person's own lists (requested, authored, assigned, merged) still name it, a search of their
 * reviews there and a read by number of the PRs they chose there (inbox-pulls.ts `MineOnlyReads`) keep the rest of
 * theirs, so those stay in Reviews and on the board. Every other repository reads as before.
 *
 * A project's repository is one the person forked when its `origin` names another repository on the same forge host
 * (SSH aliases folded) and GitHub says that one is a fork whose parent is the project's repository (`gh api
 * repos/<origin>` → `parent.full_name`, case aside). A read never waits for that answer; it is kept for this Inbox's
 * run, and a failure counts as "not a fork" and is asked again after `INBOX_REPO_TTL_MS`. GitLab and Bitbucket are
 * never asked.
 *
 * Linked machines: each machine reads its own projects' PRs under its own setting. With the setting on here, the
 * merged board follows one rule per repository: in one this machine or a linked one knows the person forked
 * (`upstreams=1` on a board read asks that machine), only the person's own PRs and the ones they chose stay.
 */
import { classifyForgeHost, normalizeForgeHost } from "@plannotator/core/forge-refs";
import { inboxPullRepoKey, INBOX_REPO_TTL_MS, type InboxPull } from "@plannotator/core/inbox-types";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { RefRunner } from "./ref-cards";

export interface InboxUpstreamOnlyMineSetting {
  on(): boolean;
  /** A save's `upstream_only_mine`: `{ on: boolean }` exactly, else a `validation_error`. `validateOnly`: checked, nothing written. */
  save(input: unknown, validateOnly?: boolean): { on: boolean };
}

export function createUpstreamOnlyMineSetting(deps: {
  loadConfig: () => Pick<PlannotatorConfig, "inboxUpstreamOnlyMine">;
  saveConfig: (change: Pick<PlannotatorConfig, "inboxUpstreamOnlyMine">) => void;
}): InboxUpstreamOnlyMineSetting {
  const on = () => deps.loadConfig().inboxUpstreamOnlyMine === true;
  return {
    on,
    save(input, validateOnly = false) {
      if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
        throw new InboxError("validation_error", "upstream_only_mine: { on: boolean }.", { field: "upstream_only_mine" });
      }
      const next = (input as { on: boolean }).on;
      if (validateOnly) return { on: on() };
      deps.saveConfig({ inboxUpstreamOnlyMine: next });
      if (on() !== next) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
      return { on: on() };
    },
  };
}

/** A repository's parent on GitHub (`owner/repo`), "" when it is no fork; throws when gh could not say. */
export type ForkParentReader = (host: string, repo: string) => Promise<string>;

export function forkParentReader(run: RefRunner): ForkParentReader {
  return async (host, repo) => {
    const result = await run("gh", ["api", "--hostname", host, `repos/${repo}`, "--jq", '.parent.full_name // ""']);
    if (result.exitCode !== 0) throw new Error(`gh api repos/${repo}: exit ${result.exitCode}`);
    return result.stdout.trim();
  };
}

/** One project's repository and its `origin`'s when that is another remote (inbox-repos.ts `origin`). */
export interface ProjectForkOrigin {
  host: string;
  /** `owner/repo`: the project's repository. */
  repo: string;
  origin: { host: string | null; display: string } | null;
}

export interface ForkUpstreams {
  /**
   * The projects' repositories (`inboxPullRepoKey`) known to be ones the person forked, from the answers kept. Never
   * waits: a check not made yet starts in the background and counts as "not forked" until it lands.
   */
  known(projects: readonly ProjectForkOrigin[]): Set<string>;
  /** The checks under way, done (tests). */
  settled(): Promise<void>;
}

export function createForkUpstreams(options: {
  parent: ForkParentReader;
  /** A check landed that found a fork: the lists read again, as after the switch. */
  onFound?: () => void;
  now?: () => number;
  retryMs?: number;
}): ForkUpstreams {
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? INBOX_REPO_TTL_MS;
  // "" is "no fork", kept for the run; null is a failure, asked again after `retryMs`.
  const parents = new Map<string, { parent: string | null; at: number }>();
  const asking = new Map<string, Promise<void>>();

  /** The fork's parent as kept, lowercased; undefined while not known. */
  const parentOf = (host: string, repo: string): string | null | undefined => {
    const key = `${host}/${repo}`.toLowerCase();
    const kept = parents.get(key);
    if (kept && (kept.parent !== null || now() - kept.at < retryMs)) return kept.parent;
    if (!asking.has(key)) {
      const job = options
        .parent(host, repo)
        .then((parent) => parent.toLowerCase(), () => null)
        .then((parent) => {
          parents.set(key, { parent, at: now() });
          if (parent) options.onFound?.();
        })
        .finally(() => asking.delete(key));
      asking.set(key, job);
    }
    return kept?.parent;
  };

  return {
    known(projects) {
      const found = new Set<string>();
      for (const { host, repo, origin } of projects) {
        // SSH aliases (`github.com-work`, `ssh.github.com`) name the same forge as the project's host.
        const name = normalizeForgeHost(host);
        const forge = name ? classifyForgeHost(name) : null;
        if (!name || forge === "gitlab" || forge === "bitbucket" || normalizeForgeHost(origin?.host) !== name) continue;
        if (!origin || origin.display.toLowerCase() === repo.toLowerCase()) continue;
        if (parentOf(name, origin.display) === repo.toLowerCase()) found.add(inboxPullRepoKey(host, repo));
      }
      return found;
    },
    async settled() {
      while (asking.size > 0) await Promise.all([...asking.values()]);
    },
  };
}

/** One of the person's own PRs: theirs, asked of them, assigned to them, or reviewed by them. */
const ownPull = (pull: Pick<InboxPull, "mine" | "requested" | "assigned" | "reviewed">) => pull.mine || pull.requested || pull.assigned === true || pull.reviewed === true;

/**
 * The merged board with the setting on: a PR that is not the person's own and not one they chose (`chosen`: docketed,
 * tied to an agent's thread), in a repository this machine or a linked one knows the person forked (`forked`), is left
 * out. One rule for the repository: this machine's rows of one only a linked machine knows too.
 */
export function forkedOthersLeftOut<T extends { pulls: InboxPull[] }>(board: T, forked: ReadonlySet<string>, chosen: ReadonlySet<string>): T {
  if (forked.size === 0) return board;
  return { ...board, pulls: board.pulls.filter((pull) => ownPull(pull) || chosen.has(pull.key) || !forked.has(inboxPullRepoKey(pull.host, pull.repo))) };
}
