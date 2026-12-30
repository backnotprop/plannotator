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
import { usePhone } from '../phone';
import { errorToast } from '../toastError';
import { coordinatorWrites } from './coordinatorStore';
import { farTicks, toggleLinked, useCoordinatorComputers } from './coordinatorComputers';
import { ticksLabel } from './coordinatorTicks';

/** What is ticked: its own project's files are always open to it, so with every project that one reads ticked. */
function ticksOf(coordinator: InboxCoordinator) {
  const settings: InboxCoordinatorSettings = { ...COORDINATOR_DEFAULT_SETTINGS, ...coordinator.settings };
  const sits = coordinator.sits_in ?? null;
  const ids = settings.looks_after === 'all' ? [...new Set([...(sits ? [sits] : []), ...settings.opens])] : settings.looks_after;
  return { all: settings.looks_after === 'all', sits, ids, linked: settings.linked ?? [] };
}

export function CoordinatorProjects({ coordinator, names }: { coordinator: InboxCoordinator; names: ReadonlyMap<string, string> }) {
  const phone = usePhone();
  const { all, sits, ids, linked } = ticksOf(coordinator);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // A linked computer's coordinator: its projects and folders are that computer's.
  const machine = coordinator.machine ?? null;
  const { model } = useComposeSessions(open, undefined, null, machine);
  const projects = model?.launch?.projects ?? [];
  const computers = useCoordinatorComputers(open, machine);
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? names.get(id) ?? 'a project';
  const said = all ? 'All projects' : ids.length > 0 ? ticksLabel([...ids.map(nameOf), ...linked.map((p) => p.name)]) : 'No projects';
  const failed = (cause: unknown) => composerToast(errorToast(cause, 'That did not work; try again.'), 7000);
  // One press at a time, each on what the one before saved: two quick ones are both kept.
  const latest = useRef(coordinator);
  latest.current = coordinator;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const press = (write: (now: ReturnType<typeof ticksOf>) => Promise<InboxCoordinator> | null) => {
    queue.current = queue.current.then(async () => {
      const saved = await write(ticksOf(latest.current));
      if (saved) latest.current = saved;
    }).catch(failed);
  };
  const save = (patch: Partial<InboxCoordinatorSettings>) => coordinatorWrites.settings(coordinator.id, patch);
  const toggle = (id: string) => press((now) => {
    // With every project, the one it sits in stays ticked: its files are always open to it.
    if (now.all && id === now.sits) return null;
    const next = now.ids.includes(id) ? now.ids.filter((one) => one !== id) : [...now.ids, id];
    return now.all ? save({ opens: next }) : next.length > 0 ? save({ looks_after: next }) : null;
  });
  const toggleAll = () => press((now) => (!now.all ? save({ looks_after: 'all', opens: now.ids }) : now.ids.length > 0 ? save({ looks_after: now.ids }) : null));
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
          phone={phone}
          drives={model.launch?.drives ?? null}
          machine={machine}
          onPick={() => {}}
          onFolder={(folder, _name, _machine, create) => press(() => coordinatorWrites.addFolder(coordinator.id, folder, create))}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
          ticks={{
            ids: new Set(ids),
            sits,
            all,
            onAll: toggleAll,
            onToggle: (project) => toggle(project.id),
            far: farTicks(computers, linked, (project, on) => press((now) => save({ linked: toggleLinked(now.linked, project, on, computers) }))),
          }}
        />
      )}
    </div>
  );
}
