/**
 * "Looks after" on a coordinator's setup page: New coordinator's own folder menu (compose/FolderMenu.tsx `ticks`), each
 * press saved at once. Its projects are read when it opens, so one with no thread in the list is there too.
 */
import { useRef, useState } from 'react';
import { COORDINATOR_DEFAULT_SETTINGS } from '../../shared/inbox/coordinator-fields';
import type { InboxCoordinator, InboxCoordinatorSettings } from '../../shared/inbox/coordinator-types';
import { FolderMenu } from '../compose/FolderMenu';
import { composerToast } from '../compose/openComposer';
import { useComposeSessions } from '../compose/useComposeSessions';
import { Icon } from '../icons';
import { errorToast } from '../toastError';
import { coordinatorWrites } from './coordinatorStore';
import { ticksLabel } from './coordinatorTicks';

export function CoordinatorProjects({ coordinator, names }: { coordinator: InboxCoordinator; names: ReadonlyMap<string, string> }) {
  const settings: InboxCoordinatorSettings = { ...COORDINATOR_DEFAULT_SETTINGS, ...coordinator.settings };
  const all = settings.looks_after === 'all';
  const sits = coordinator.sits_in ?? null;
  // Its own project's files are always open to it, so with every project that one reads ticked.
  const ids = settings.looks_after === 'all' ? [...new Set([...(sits ? [sits] : []), ...settings.opens])] : settings.looks_after;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { model } = useComposeSessions(open);
  const projects = model?.launch?.projects ?? [];
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? names.get(id) ?? 'a project';
  const said = all ? 'All projects' : ticksLabel(ids.map(nameOf));
  const failed = (cause: unknown) => composerToast(errorToast(cause, 'That did not work; try again.'), 7000);
  const save = (patch: Partial<InboxCoordinatorSettings>) => void coordinatorWrites.settings(coordinator.id, patch).catch(failed);
  const keep = (next: string[]) => (all ? save({ opens: next }) : next.length > 0 && save({ looks_after: next }));
  return (
    <div className="ib-co-ticks">
      <button ref={button} type="button" className="ib-co-pick" data-compose-folder="" data-co-projects="" aria-haspopup="listbox" aria-expanded={open} aria-label={`Looks after: ${said}`} onClick={() => setOpen(!open)}>
        <span className="ib-co-pickl">{said}</span>
        <Icon name="chevD" size={13} />
      </button>
      {open && model && (
        <FolderMenu
          projects={projects}
          selected={sits}
          home={model.home ?? null}
          phone={false}
          drives={model.launch?.drives ?? null}
          onPick={() => {}}
          onFolder={(folder, _name, _machine, create) => void coordinatorWrites.addFolder(coordinator.id, folder, create).catch(failed)}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
          ticks={{
            ids: new Set(ids),
            sits,
            all,
            onAll: () => (all ? ids.length > 0 && save({ looks_after: ids }) : save({ looks_after: 'all', opens: ids })),
            onToggle: (project) => keep(ids.includes(project.id) ? ids.filter((id) => id !== project.id) : [...ids, project.id]),
          }}
        />
      )}
    </div>
  );
}
