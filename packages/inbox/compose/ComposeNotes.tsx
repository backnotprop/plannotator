/**
 * Compose's notes under To that say why nothing can be sent yet: no agent at all, or Start held for an agent too old
 * for Plannotator's plugin (heldStart.ts). The grey notice card, as every compose note. And the session a draft or
 * message was for, ended: To's words for it, and its note under To.
 */
import type { InboxDraftTo, InboxLaunchHeld } from '@plannotator/core/inbox-types';
import { whenTime } from '../format';
import { HostMark, Icon } from '../icons';
import { hostLabel } from './model';
import { SessionDetail } from './ToPicker';
import { noAgentRunning } from '../inboxes/current';

/** No live agent and none to start: nothing can be sent. */
export function NoAgentNote({ projectName, box }: { projectName: string | null; box: boolean }) {
  return (
    <div className="ib-cp-note" data-compose-note="none">
      <Icon name="info" size={16} />
      <div>
        <b>{noAgentRunning(projectName ? ` in ${projectName}` : '')}.</b>
        <p>{box ? `A review needs one. Start Claude Code, Pi or OpenCode in the project and it shows up here.` : <>Nothing can be sent until one is. It is kept as a draft under Drafts, and you send it when Claude Code, Pi or OpenCode is running.</>}</p>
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

/** Under the words, what a start does that the person should know before they send: where Conductor works, and a computer that is asleep. */
export function StartNotes({ start, asleep }: { start: { agent: string; name: string }; asleep: { name: string; since: string } | null }) {
  return (
    <>
      {start.agent === 'conductor' && (
        <p className="ib-cp-asleep" data-compose-note="conductor">
          <span>Conductor works on GitHub's copy of this project. Your changes here go with your message; what it makes comes back on GitHub, as a branch or PR.</span>
        </p>
      )}
      {asleep && (
        <p className="ib-cp-asleep" data-compose-note="asleep">
          <Icon name="moon" size={15} />
          <span>
            {asleep.name} is asleep (since {whenTime(asleep.since)}). Your message waits here, and {start.name} starts on {asleep.name} when it's back. You can cancel it until then.
          </span>
        </p>
      )}
    </>
  );
}

/** To's words for the session a draft or message was for, ended: its agent struck, "· ended". */
export function EndedTo({ ended }: { ended: InboxDraftTo }) {
  return (
    <>
      <HostMark host={ended.host} agent={ended.session} />
      <s>{hostLabel(ended.host)}</s>
      {ended.project_name ? (
        <SessionDetail name={ended.project_name} root={ended.project_root} suffix="ended" />
      ) : (
        <span className="ib-cp-tod">· ended</span>
      )}
    </>
  );
}

/** The session this draft (`draft`) or message was for, ended; Pick a session while another is live (`onPick`). */
export function EndedNote({ ended, draft, onPick }: { ended: InboxDraftTo; draft: boolean; onPick: (() => void) | null }) {
  return (
    <div className="ib-cp-note ib-warn" data-compose-note="ended">
      <Icon name="warn" size={16} />
      <div>
        <b>The {hostLabel(ended.host)} session this {draft ? 'draft' : 'message'} was for has ended.</b>
        <p>
          {ended.project_name ? `It was in ${ended.project_name}` : 'It'}
          {ended.started_at ? `, started ${whenTime(ended.started_at)}` : ''}. Pick a live session to send it, or keep it as a draft.
        </p>
        {onPick && (
          <button type="button" className="ib-btn ib-sm" onClick={onPick} data-compose-pick="">
            Pick a session
          </button>
        )}
      </div>
    </div>
  );
}

/** The draft changed in another window: keep what is written here, or take the other. */
export function DraftConflict({ onMine, onOther }: { onMine: () => void; onOther: () => void }) {
  return (
    <span className="ib-cp-conflict">
      <button type="button" className="ib-lnk" onClick={onMine}>
        Keep mine
      </button>
      <button type="button" className="ib-lnk" onClick={onOther}>
        Use the other
      </button>
    </span>
  );
}
