import { isInboxCloudOwnPlace } from '@plannotator/core/inbox-cloud';
import { inboxLaunchInOrca, inboxLaunchInT3, type InboxLaunchRecord, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { selfMachineId } from '../inboxUrl';
import { startedWords } from '../scheduled/thread';
import { labelOf, useSessionLabels } from '../sessionLabels';
import { LaunchChoiceMeta } from './LaunchChoiceMeta';
import { hostName } from './NewMessage';

/**
 * A thread a coordinator opened to an agent already running (its root's stored `coordinator_note` of kind `send`, never
 * its words; no launch, so no StartedBy): "Release week opened this thread with Grok helper in ledger". The agent by
 * the name New message's To shows it (its session's name), else its agent's; " in <project>" only when the project is
 * known and is not a cloud agent's own place (its home, named after it: "with Grok helper in Grok helper" says nothing).
 */
export function SentBy({ root, project }: { root: InboxMessageWire | undefined; project: { name: string; root: string } | null | undefined }) {
  const labels = useSessionLabels();
  const note = root?.coordinator_note;
  const to = root?.to;
  if (note?.kind !== 'send' || !to) return null;
  const where = project && !isInboxCloudOwnPlace(project.root, to.session) ? project.name : null;
  return (
    <div className="ib-tmeta" data-sent-by="">
      <span>
        {note.name || 'Coordinator'} opened this thread with <bdi>{labelOf(labels, to.session) ?? hostName(to.host)}</bdi>
        {where ? (
          <>
            {' '}
            in <bdi>{where}</bdi>
          </>
        ) : null}
      </span>
    </div>
  );
}

/**
 * A launched thread's meta line: "You started Claude Code in acme-api" ("Routine · Claude Code in acme-api"
 * when a schedule started it), then Full permissions and what was asked at launch. Started in T3 Code: "In T3 Code",
 * with the model T3 runs it on once that is known, in place of what was asked (T3 picks the model there).
 */
export function StartedBy({ launched, root, project, coordinatorChat }: { coordinatorChat?: boolean; launched: InboxLaunchRecord; root: InboxMessageWire | undefined; project: string }) {
  const inT3 = inboxLaunchInT3(launched);
  return (
    <div className="ib-tmeta" data-started-by="" data-launched={launched.id}>
      <span>
        {startedWords(root)}
        {coordinatorChat ? 'this chat' : hostName(launched.agent)} in <bdi>{project}</bdi>
        {/* Started from another linked machine's window (remote launch): which one. */}
        {launched.from && launched.from.machine !== selfMachineId() && <> from {launched.from.name}</>}
      </span>
      {launched.full_permissions && (
        <>
          <span className="ib-tdot" aria-hidden="true" />
          <span data-launch-full="">Full permissions</span>
        </>
      )}
      {/* Started in Orca: "In Orca", then what was asked (Orca starts it on the person's own pick). */}
      {inboxLaunchInOrca(launched) && (
        <>
          <span className="ib-tdot" aria-hidden="true" />
          <span data-launch-orca="">In Orca</span>
        </>
      )}
      {inT3 ? (
        <>
          <span className="ib-tdot" aria-hidden="true" />
          <span data-launch-t3="">
            In T3 Code{launched.inner?.model ? ` · ${launched.inner.model}` : ''}
            {/* T3 didn't take the person's model: it runs on T3's own, and says so. */}
            {launched.t3?.declined && launched.inner?.model !== launched.t3.declined ? ` (T3 Code didn't take ${launched.t3.declined})` : ''}
            {launched.t3?.declined_effort && !launched.t3.declined ? ` (T3 Code didn't take the effort ${launched.t3.declined_effort})` : ''}
          </span>
        </>
      ) : (
        <LaunchChoiceMeta launch={launched} />
      )}
    </div>
  );
}
