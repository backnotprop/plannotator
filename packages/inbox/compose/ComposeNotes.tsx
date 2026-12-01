/**
 * Compose's notes under To that say why nothing can be sent yet: no agent at all, or Start held for an agent too old
 * for Plannotator's plugin (heldStart.ts). The grey notice card, as every compose note.
 */
import type { InboxLaunchHeld } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';

/** No live agent and none to start: nothing can be sent. */
export function NoAgentNote({ projectName, box }: { projectName: string | null; box: boolean }) {
  return (
    <div className="ib-cp-note" data-compose-note="none">
      <Icon name="info" size={16} />
      <div>
        <b>No agent is running{projectName ? ` in ${projectName}` : ''}.</b>
        <p>{box ? `A review needs one. Start Claude Code, Pi or OpenCode in the project and it shows up here.` : <>Nothing can be sent until one is. Save it as a draft; it waits under Drafts, and you send it when Claude Code, Pi or OpenCode is running.</>}</p>
      </div>
    </div>
  );
}

/** To names a new session of an agent too old for the plugin: why Start is held, and what to update it to. */
export function HeldStartNote({ held, name }: { held: InboxLaunchHeld; name: string }) {
  return (
    <div className="ib-cp-note" data-compose-note="held">
      <Icon name="info" size={16} />
      <div>
        <b>
          {name} {held.version} is too old for Plannotator {held.plannotator}.
        </b>
        <p>
          A session started now would never answer. Update {name} to {held.needs} or newer.
        </p>
      </div>
    </div>
  );
}
