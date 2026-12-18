import { Icon } from '../icons';
import { tildePath } from '../format';

/**
 * Compose's folder-missing note (launch, screen 13): the project To starts in isn't there, or is on a drive that isn't
 * connected (`unplugged`: its name). Nothing is sent until another project is picked (`onPick` opens the folder menu).
 */
export function FolderMissingNote({ root, home, project, agentName, unplugged, scratch, onPick }: { root: string; home: string | null; project: string; agentName: string; unplugged: string | null; scratch: boolean; onPick: () => void }) {
  return (
    <div className="ib-cp-note ib-warn" data-compose-note="folder-missing">
      <Icon name="warn" size={16} />
      <div>
        {unplugged ? (
          <b>
            <bdi>{unplugged}</bdi> isn't connected.
          </b>
        ) : (
          <b>
            <bdi>{tildePath(root, home)}</bdi> isn't there any more.
          </b>
        )}
        <p>
          {unplugged ? (
            <>
              Connect it to start {agentName} in <bdi>{project}</bdi>, or pick another project. Nothing is sent until you do.
            </>
          ) : (
            <>
              It was moved or deleted. Pick another project{scratch ? ', or a new scratch folder,' : ''} to start {agentName} in. Nothing is sent until you do.
            </>
          )}
        </p>
        <button type="button" className="ib-btn ib-sm" onClick={onPick} data-compose-pick-folder="">
          Pick a project
        </button>
      </div>
    </div>
  );
}
