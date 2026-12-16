import { useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { INBOX_NO_PROJECT } from '@plannotator/core/inbox-types';
import type { ProjectFolder } from '../api';
import { tildePath } from '../format';
import { Icon } from '../icons';
import { usePortal } from './BoardFilter';

export interface ProjectPick {
  names: ReadonlyMap<string, string>;
  projects: readonly ProjectFolder[];
  pick: (id: string) => void;
}

export function NewCardProjectPicker({ projects, project, home, onPick }: { projects: readonly ProjectFolder[]; project: ProjectFolder | null; home: string | null; onPick: (id: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const label = project ? (
    <>
      <Icon name="folder" size={15} />
      <b dir="auto" className="ib-ncd-pname">
        {project.name}
      </b>
      <span className="ib-cp-tod">{tildePath(project.root, home)}</span>
    </>
  ) : (
    <>
      <Icon name="minus" size={15} />
      <b className="ib-ncd-pname">No project</b>
    </>
  );
  if (projects.length === 0) return <span className="ib-ncd-proj">{label}</span>;
  const current = project?.id ?? INBOX_NO_PROJECT;
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger className="ib-cp-tobtn" aria-label={`Project: ${project?.name ?? 'No project'}. Change`} data-new-card-project={current}>
        {label}
        <Icon name="chevD" size={14} />
      </Menu.Trigger>
      <Menu.Portal container={typeof document !== 'undefined' ? (document.querySelector('dialog[data-dialog="new-card"]') as HTMLElement | null) ?? undefined : undefined}>
        <Menu.Positioner className="ib-pm-pos" side="top" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm" aria-label="Project">
            {projects.map((p) => (
              <Menu.Item key={p.id} className="ib-pmi" label={p.name} onClick={() => onPick(p.id)} data-new-card-project-option={p.id}>
                <Icon name={p.id === current ? 'check' : 'folder'} size={15} />
                <span dir="auto">{p.name}</span>
              </Menu.Item>
            ))}
            <Menu.Separator className="ib-pm-sep" />
            <Menu.Item className="ib-pmi" label="No project" onClick={() => onPick(null)} data-new-card-project-option={INBOX_NO_PROJECT}>
              <Icon name={current === INBOX_NO_PROJECT ? 'check' : 'minus'} size={15} />
              <span>No project</span>
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function CardProjectMenu({ projects, onPick }: { projects: readonly ProjectFolder[]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const portal = usePortal(trigger);
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger ref={trigger} className="ib-crdp-ini" data-card-project={INBOX_NO_PROJECT} aria-label="Project: No project. Change" disabled={projects.length === 0}>
        <Icon name="minus" size={14} />
        <span>No project</span>
        {projects.length > 0 && <Icon name="chevD" size={13} />}
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm ib-bflt-menu" aria-label="Project" data-card-project-menu="">
            {projects.map((p) => (
              <Menu.Item key={p.id} className="ib-pmi" label={p.name} onClick={() => onPick(p.id)} data-card-project-option={p.id}>
                <span className="ib-bflt-ico" aria-hidden="true">
                  <Icon name="folder" size={14} />
                </span>
                <span className="ib-pmi-l" dir="auto">
                  {p.name}
                </span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
