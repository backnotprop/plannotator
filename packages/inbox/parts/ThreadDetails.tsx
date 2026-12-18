import { useId, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { tildePath } from '@plannotator/core/inbox-format';
import { inboxLaunchInOrca, inboxLaunchInT3, type InboxLaunchRecord, type InboxThread } from '@plannotator/core/inbox-types';
import { shortLaunchModel } from '../compose/launchChoice';
import { startedLine, type FactWords } from '../components/StartedBy';
import { cutMiddle } from '../pulls/PullDetails';
import { plural } from '../format';
import { Icon } from '../icons';
import { firstWindow } from '../panes/firstWindow';
import { spanWords } from '../thread/helpers';
import './quietTop.css';

export type ThreadFactsInput = {
  thread: InboxThread;
  launched: InboxLaunchRecord | null;
  withName: string | null;
  coordinatorChat: boolean;
  home: string | null | undefined;
};

const NAME_KEEP = 32;
const PATH_KEEP = 44;

/**
 * What the thread's top no longer says, in reading order: how it started, its folder, the permissions and model it
 * started with, how many messages over what time. A linked computer's older Inbox may send no launch: what it sent shows.
 */
export function threadFacts({ thread, launched, withName, coordinatorChat, home }: ThreadFactsInput): FactWords[] {
  const facts: (FactWords | null | false)[] = [startedLine(thread, launched, withName, coordinatorChat)];
  const folder = launched?.folder || thread.project.root;
  if (folder) facts.push([{ name: tildePath(folder, home), path: true }]);
  if (launched) {
    const inT3 = inboxLaunchInT3(launched);
    if (launched.full_permissions) facts.push(['Full permissions']);
    else if (launched.agent === 'claude-code' && !inT3) facts.push([launched.own_mode ? 'Your default mode' : 'Auto mode']);
    if (inboxLaunchInOrca(launched)) facts.push(['In Orca']);
    const model = inT3 ? launched.inner?.model : launched.model ? shortLaunchModel(launched.model) : null;
    const choice = [model, !inT3 && launched.effort ? `${launched.effort} effort` : null, inT3 ? null : launched.primary_agent].filter(Boolean).join(', ');
    if (inT3) facts.push([`In T3 Code${choice ? `, ${choice}` : ''}`]);
    else if (choice) facts.push([choice]);
  }
  const last = thread.messages[thread.messages.length - 1];
  if (thread.messages[0] && last) facts.push([`${plural(firstWindow(thread)?.total ?? thread.messages.length, 'message')}, ${spanWords(thread.messages[0].created_at, last.created_at)}`]);
  return facts.filter((fact): fact is FactWords => !!fact && fact.some((part) => (typeof part === 'string' ? part.trim() : part.name)));
}

function Words({ words }: { words: FactWords }) {
  return (
    <>
      {words.map((part, i) => {
        if (typeof part === 'string') return part;
        const cut = cutMiddle(part.name, part.path ? PATH_KEEP : NAME_KEEP);
        return cut === part.name ? <bdi key={i}>{part.name}</bdi> : (
          <bdi key={i}>
            <span aria-hidden="true">{cut}</span>
            <span className="ib-sr">{part.name}</span>
          </bdi>
        );
      })}
    </>
  );
}

/** Details in a thread's ⋯ menu: one row that opens the facts under it, arrow at its right end; Enter or a press toggles. */
export function ThreadDetailsItem(props: ThreadFactsInput) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const facts = threadFacts(props);
  if (facts.length === 0) return null;
  return (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi ib-tdx" label="Details" closeOnClick={false} aria-expanded={open} aria-controls={id} aria-describedby={id} onClick={() => setOpen((was) => !was)} data-thread-details-item="">
        <Icon name="info" size={15} />
        Details
        <span className="ib-zsub">
          <Icon name={open ? 'chevU' : 'chevD'} size={13} />
        </span>
      </Menu.Item>
      <div id={id} className="ib-tdx-facts" hidden={!open} data-thread-details="">
        {facts.map((fact, i) => (
          <div key={i} data-thread-fact="">
            <Words words={fact} />
          </div>
        ))}
      </div>
    </>
  );
}
