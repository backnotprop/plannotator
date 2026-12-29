/**
 * Where a Claude cloud session starts: a repository and one of the branches checked out on that computer, never a
 * folder (`GET /api/inbox/launch/cloud-repos`). Read when New thread opens and kept, so nothing waits for it: until a
 * computer has answered (or where an older Inbox can't), its projects stand in by name.
 */
import { useEffect, useMemo, useState } from 'react';
import type { InboxCloudRepo, InboxCloudRepoCheckout } from '@plannotator/core/inbox-types';
import { get } from '../api';
import { inboxUrl } from '../inboxUrl';

export interface CloudAt {
  repo: InboxCloudRepo;
  checkout: InboxCloudRepoCheckout;
}

/** The repositories of the projects that can be started in there; `read` null: not answered. */
export function cloudReposOn(read: readonly InboxCloudRepo[] | null, projects: readonly { id: string; name: string; exists: boolean }[]): InboxCloudRepo[] {
  const there = projects.filter((p) => p.exists && p.id.startsWith('prj_'));
  if (!read) return there.map((p) => ({ repo: p.name, github: true, checkouts: [{ project_id: p.id, branch: null }] }));
  const ids = new Set(there.map((p) => p.id));
  return read.map((repo) => ({ ...repo, checkouts: repo.checkouts.filter((c) => ids.has(c.project_id)) })).filter((repo) => repo.checkouts.length > 0);
}

/** A project's repository and branch: the worktree picked while it is listed, else the project's own folder. */
export function cloudAt(repos: readonly InboxCloudRepo[], project: string, folder?: string): CloudAt | null {
  for (const repo of repos) {
    const mine = repo.checkouts.filter((c) => c.project_id === project);
    const checkout = (folder && repo.checkouts.find((c) => c.folder === folder)) || mine.find((c) => !c.folder) || mine[0];
    if (checkout && (mine.length > 0 || checkout.folder === folder)) return { repo, checkout };
  }
  return null;
}

export const cloudBranch = (checkout: InboxCloudRepoCheckout): string | null => checkout.branch ?? checkout.commit ?? null;

/** "acme/harbor · main" */
export const cloudWhere = ({ repo, checkout }: CloudAt): string => [repo.repo, cloudBranch(checkout)].filter(Boolean).join(' · ');

/** Where a start row says it starts: a cloud session's repository, else the project. */
export const startWhere = (start: { project: { name: string }; cloud?: { at?: CloudAt | null } }): string => (start.cloud?.at ? cloudWhere(start.cloud.at) : start.project.name);

/** A repository's branches to choose from, each once: two clones at one branch start the same session. */
export function cloudBranches(repo: InboxCloudRepo, picked?: InboxCloudRepoCheckout): InboxCloudRepoCheckout[] {
  const out: InboxCloudRepoCheckout[] = [];
  for (const one of repo.checkouts) {
    const same = out.findIndex((c) => cloudBranch(c) === cloudBranch(one));
    if (same < 0) out.push(one);
    else if (one === picked) out[same] = one;
  }
  return out;
}

/** What Claude would start without, or take from the computer, said before Send. */
export function cloudNote(at: CloudAt, unpushed: number | null, place: string): string | null {
  if (at.repo.uploads) return `${at.repo.github ? 'Claude had no access to it on GitHub last time, so it' : 'Not on GitHub: Claude'} gets a copy from ${place}, uncommitted changes to tracked files too. It must be under 100 MB.`;
  if (!unpushed) return null;
  return unpushed === 1 ? `1 commit on ${place} isn’t on GitHub yet, so Claude starts without it.` : `${unpushed} commits on ${place} aren’t on GitHub yet, so Claude starts without them.`;
}

const keptRepos = new Map<string, InboxCloudRepo[]>();
const keptUnpushed = new Map<string, number | null>();
/** Tests: each starts with nothing read. */
export function resetCloudReposForTests(): void {
  keptRepos.clear();
  keptUnpushed.clear();
}

/** The computers' last answers, each asked again when New thread opens. */
export function useCloudRepos(machines: readonly (string | null)[]): { read: (machine: string | null) => InboxCloudRepo[] | null; version: number } {
  const [version, setVersion] = useState(0);
  const key = machines.map((m) => m ?? '').join(',');
  useEffect(() => {
    if (machines.length === 0) return;
    const controller = new AbortController();
    for (const machine of machines) {
      get<{ repos: InboxCloudRepo[] }>(inboxUrl('/launch/cloud-repos', undefined, machine), controller.signal).then(
        ({ repos }) => {
          if (!Array.isArray(repos)) return;
          keptRepos.set(machine ?? '', repos);
          if (!controller.signal.aborted) setVersion((n) => n + 1);
        },
        () => {},
      );
    }
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, machines.length]);
  return { read: (machine) => keptRepos.get(machine ?? '') ?? null, version };
}

/** The picked branch's commits that are not on GitHub, as that computer's git last knew. */
export function useUnpushed(at: CloudAt | null, machine: string | null): number | null {
  const [, setVersion] = useState(0);
  const query = useMemo(() => {
    if (!at || at.repo.uploads || cloudBranch(at.checkout) === null) return null;
    return new URLSearchParams({ project: at.checkout.project_id, ...(at.checkout.folder ? { checkout: at.checkout.folder } : {}) }).toString();
  }, [at]);
  const key = `${machine ?? ''}?${query}`;
  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    get<{ unpushed: number | null }>(inboxUrl('/launch/cloud-repos', query, machine), controller.signal).then(
      ({ unpushed }) => {
        if (keptUnpushed.size > 200) keptUnpushed.clear();
        keptUnpushed.set(key, unpushed);
        if (!controller.signal.aborted) setVersion((n) => n + 1);
      },
      () => {},
    );
    return () => controller.abort();
  }, [key, query, machine]);
  return query === null ? null : (keptUnpushed.get(key) ?? null);
}
