import { useRef, useState, type ReactNode } from 'react';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { cloudAt, cloudBranch, cloudBranches, cloudNote, cloudWhere, useUnpushed } from './cloudRepos';
import type { ClaudeCloudOn } from './claudeCloud';
import type { ComposeStart, MachineLaunchProject } from './model';
import { PickMenu, type MenuItem } from './PickMenu';

/** One computer's repositories to start in; `on` null: it never starts a cloud session. */
export interface CloudComputer {
  machine: string | null;
  name: string;
  on: ClaudeCloudOn | null;
  projects: readonly MachineLaunchProject[];
}

const keyOf = (machine: string | null, project: string, folder?: string) => `${machine ?? ''}|${project}|${folder ?? ''}`;

/**
 * Where To's Claude cloud session starts (cloudRepos.ts): "acme/harbor · main", which opens the repositories. Where
 * several of its branches are checked out, the branch opens them. `note`: the line under it, when Claude takes a copy or
 * starts without commits that were never pushed.
 */
export function useCloudWhere(input: { start: (ComposeStart & { machine: string | null }) | null; machineName: string | null; computers: readonly CloudComputer[]; phone: boolean; onPick: (start: ComposeStart) => void }) {
  const { start, computers, phone } = input;
  const at = start?.cloud?.at ?? null;
  const [open, setOpen] = useState<'repo' | 'branch' | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const unpushed = useUnpushed(at, start?.machine ?? null);
  const note = at && cloudNote(at, unpushed, input.machineName ?? 'this computer');
  const close = (focusBack: boolean) => {
    if (focusBack) box.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus({ preventScroll: true });
    setOpen(null);
  };

  const control = (className: string, chevron: number): ReactNode => {
    if (!start?.cloud) return null;
    const branch = at && cloudBranch(at.checkout);
    const branches = at ? cloudBranches(at.repo, at.checkout) : [];
    const many = branches.length > 1;
    const grouped = computers.length > 1;
    const pick = (key: string) => {
      for (const c of computers) {
        for (const checkout of c.on?.repos?.flatMap((repo) => repo.checkouts) ?? []) {
          const project = keyOf(c.machine, checkout.project_id, checkout.folder) === key && c.projects.find((p) => p.id === checkout.project_id);
          if (!project) continue;
          setOpen(null);
          return input.onPick({ agent: start.agent, name: start.name, project, cloud: { pairing: start.cloud!.pairing, ...(checkout.folder ? { checkout: checkout.folder } : {}) } });
        }
      }
    };
    const repos: MenuItem[] = computers.flatMap((c): MenuItem[] => {
      const cap = grouped ? c.name : undefined;
      const why = !c.on ? 'It can’t start Claude cloud sessions' : c.on.note;
      if (why !== null) return [{ key: `off:${c.machine ?? ''}`, title: why, cap, off: true }];
      return (c.on!.repos ?? []).map((repo) => {
        const here = !!at && c.machine === start.machine && repo === cloudAt(c.on!.repos!, at.checkout.project_id, at.checkout.folder)?.repo;
        const first = here ? at.checkout : repo.checkouts[0]!;
        const count = cloudBranches(repo).length;
        return { key: keyOf(c.machine, first.project_id, first.folder), title: repo.repo, quiet: count > 1 ? `${count} branches` : cloudBranch(first), cap };
      });
    });
    const selected = at ? keyOf(start.machine, at.checkout.project_id, at.checkout.folder) : '';
    const words = at ? cloudWhere(at) : 'Choose a repository';
    const press = (which: 'repo' | 'branch') => () => setOpen((was) => (was === which ? null : which));
    return (
      <span ref={box} className="ib-cp-cloudat">
        <Tip content={words} cut>
          <button type="button" className={className} data-compose-repo={at?.repo.repo ?? ''} aria-haspopup="listbox" aria-expanded={open === 'repo'} aria-label={at ? `Repository: ${at.repo.repo}${!many && branch ? `, ${branch}` : ''}. Change` : words} onClick={press('repo')}>
            <bdi data-cuts-first="">{at ? at.repo.repo : words}</bdi>
            {!many && branch && (
              <>
                <span className="ib-cp-clouddot"> · </span>
                <bdi>{branch}</bdi>
              </>
            )}
            <Icon name="chevD" size={chevron} />
          </button>
        </Tip>
        {many && (
          <>
            <span className="ib-cp-in">·</span>
            <Tip content={branch ?? ''} cut>
              <button type="button" className={className} data-compose-branch={branch ?? ''} aria-haspopup="listbox" aria-expanded={open === 'branch'} aria-label={`Branch: ${branch}. Change`} onClick={press('branch')}>
                <bdi data-cuts-first="">{branch}</bdi>
                <Icon name="chevD" size={chevron} />
              </button>
            </Tip>
          </>
        )}
        {input.machineName && (
          <span className="ib-cp-in ib-cp-cloudon" data-compose-machine={start.machine ?? undefined}>
            · <bdi>{input.machineName}</bdi>
          </span>
        )}
        {open === 'repo' && <PickMenu className="ib-cp-cloudmenu" title="Repository" find="Find a repository" phone={phone} within={box} items={repos} selected={selected} onPick={pick} onClose={close} />}
        {open === 'branch' && <PickMenu className="ib-cp-cloudmenu" title="Branch" icon="gitBranch" phone={phone} within={box} items={branches.map((c) => ({ key: keyOf(start.machine, c.project_id, c.folder), title: cloudBranch(c) ?? '' }))} selected={selected} onPick={pick} onClose={close} />}
      </span>
    );
  };

  return {
    open: !!start?.cloud && open !== null,
    close: () => setOpen(null),
    control: start?.cloud ? control : null,
    note: note ? (
      <div className="ib-cp-cloudnote" role="status" data-compose-cloud-note="">
        {note}
      </div>
    ) : null,
  };
}
