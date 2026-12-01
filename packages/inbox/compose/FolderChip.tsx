import { tildePath } from '../format';
import { Icon } from '../icons';
import type { ComposeStart } from './model';
import { PlaceMark } from './PlaceMark';

/**
 * Where a new session starts: the "in <project>" chip on New message's To line (a phone's line over the foot's row),
 * which opens the where panel (a phone's folder menu). Another computer's project names its computer, as the list's
 * rows do ("billing-svc · Mac mini"). The place that computer starts the agent in follows it as its logo.
 */
export function FolderChip({
  start,
  home,
  machineName,
  asleep,
  open,
  onToggle,
  className,
  chevron,
  place,
  phone,
}: {
  start: ComposeStart & { machine: string | null };
  /** Where that computer starts this agent (the launch block's `starts_in`): its logo follows the chip (PlaceMark.tsx). */
  place?: string | null;
  phone: boolean;
  /** That computer's home folder, for `~/…`. */
  home: string | null;
  machineName: string | null;
  asleep: boolean;
  open: boolean;
  onToggle: () => void;
  className: string;
  chevron: number;
}) {
  const where = start.create ? `a new folder at ${start.folder}, made when you send` : start.clone ? `${start.folder}, cloned from ${start.clone.host}/${start.clone.slug} when you send` : tildePath(start.project.root, home);
  const chip = (
    <button
      type="button"
      className={className}
      data-compose-folder={start.project.id}
      data-missing={start.project.exists ? undefined : ''}
      aria-haspopup="listbox"
      aria-expanded={open}
      data-compose-folder-machine={start.machine ?? undefined}
      data-compose-folder-new={start.create ? '' : undefined}
      data-compose-folder-clone={start.clone ? start.clone.slug : undefined}
      aria-label={`Start in: ${start.project.name}, ${where}${machineName ? `, on ${machineName}${asleep ? ', asleep' : ''}` : ''}${start.project.exists ? '' : ', not there any more'}. Change`}
      onClick={onToggle}
    >
      {/* A13: a folder the Send makes carries the new-folder mark until then. */}
      {start.create && <Icon name="folderPlus" size={15} />}
      {/* C13: a clone carries the git mark until the Send clones it. */}
      {start.clone && <Icon name="gitBranch" size={15} />}
      {/* A project: the folder mark, as the approved To line draws it (a phone's line keeps its words alone). */}
      {!start.create && !start.clone && !phone && <Icon name="folder" size={15} />}
      {start.project.exists ? <bdi>{start.project.name}</bdi> : <s>{start.project.name}</s>}
      {machineName && (
        <span className="ib-cp-on" data-compose-machine={start.machine ?? undefined}>
          · <bdi>{machineName}</bdi>
        </span>
      )}
      <Icon name="chevD" size={chevron} />
    </button>
  );
  return (
    <>
      {chip}
      <PlaceMark place={place} phone={phone} />
    </>
  );
}
