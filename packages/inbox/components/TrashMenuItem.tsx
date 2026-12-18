import { DropdownMenuItem } from '@plannotator/ui/components/ui/dropdown-menu';
import { setTrashed, trashable, useThreadMarks } from '../data/artifactMarks';
import { Icon } from '../icons';

/** Move to trash in a menu (the viewer's More, a phone tile's ⋯). Nothing for what cannot go or is already there. */
export function TrashMenuItem({ threadId, artifactKey, name, trashed }: { threadId: string; artifactKey: string; name: string; trashed: boolean }) {
  const away = useThreadMarks(threadId).some((m) => m.key === artifactKey && (m.trashed_at || m.removed_at));
  if (trashed || away || !trashable(threadId)) return null;
  return (
    <DropdownMenuItem className="text-xs" onClick={() => void setTrashed(threadId, artifactKey, name, true)} data-artifact-trash-item={artifactKey}>
      <Icon name="trash" size={15} className="ib-appi ib-glyph" />
      <span className="flex-1">Move to trash</span>
    </DropdownMenuItem>
  );
}
