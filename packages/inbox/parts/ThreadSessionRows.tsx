import { useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { inboxRunsInWords, type InboxParticipant } from '@plannotator/core/inbox-types';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import type { InboxToastModel } from '../components/Toast';
import { cutMiddle } from '../cutMiddle';
import { useSessionReopen } from '../data/sessionReopen';
import { plural } from '../format';
import { Icon } from '../icons';
import { openableSessions, type OpenableSession, type SessionNames } from './threadOpenable';

/** A whole UUID; a longer id is cut to fit beside its icon on a phone. */
const ID_KEEP = 36;
const ID_CUT = 34;
const NAME_KEEP = 32;

export interface ThreadSessionRowsProps {
  threadId: string;
  participants: readonly InboxParticipant[];
  /** The session a reply goes to now. */
  first: string | null;
  authors: SessionNames;
  /** The linked computer the thread lives on; null for this one. */
  computer: string | null;
  onToast?: (toast: Omit<InboxToastModel, 'id'>) => void;
  /** Details is open. */
  shown: boolean;
}

/** The thread's sessions in ⋯ Details: each one's id and the command that opens it again, copied by a press. Read as the menu opens, so the rows are whole before Details is. */
export function ThreadSessionRows({ threadId, participants, first, authors, computer, onToast, shown }: ThreadSessionRowsProps) {
  const sessions = openableSessions(participants, first, authors);
  const reopen = useSessionReopen(threadId, sessions.map((s) => s.session));
  const [others, setOthers] = useState(false);
  if (!shown || sessions.length === 0) return null;
  const copy = (text: string, what: string) => void copyTextToClipboard(text).then((ok) => onToast?.(ok ? { icon: 'check', lead: 'Copied', detail: what } : { icon: 'warn', lead: 'Not copied' }));
  const several = sessions.length > 1;
  const rows = (s: OpenableSession) => {
    const found = Object.hasOwn(reopen, s.session) ? reopen[s.session]! : null;
    const id = found?.session ?? s.session;
    const name = several ? s.name : s.own;
    const resume = `Copy resume command${computer ? ` for ${computer}` : ''}`;
    return (
      <div key={s.session} data-thread-session={id}>
        {name && <div className="ib-tdx-line" data-thread-session-name=""><bdi>{cutMiddle(name, NAME_KEEP)}</bdi></div>}
        {found?.open && <div className="ib-tdx-line" data-thread-session-open="">{found.runs_in ? `Running in ${inboxRunsInWords(found.runs_in)}` : 'Running now'}</div>}
        <Menu.Item className="ib-pmi ib-tdx-copy" label="Copy session ID" aria-label={`Copy session ID ${id}`} onClick={() => copy(id, 'the session ID')} data-copy-item="session-id">
          <span className="ib-mono">{id.length > ID_KEEP ? cutMiddle(id, ID_CUT) : id}</span>
          <Icon name="copy" size={13} />
        </Menu.Item>
        {found?.command && (
          <Menu.Item className="ib-pmi ib-tdx-copy" label={resume} aria-label={resume} onClick={() => copy(found.command!, 'the resume command')} data-copy-item="session-resume">
            <span>{resume}</span>
            <Icon name="copy" size={13} />
          </Menu.Item>
        )}
      </div>
    );
  };
  return (
    <div className="ib-tdx-sessions">
      {rows(sessions[0]!)}
      {several && (
        <Menu.Item className="ib-pmi ib-tdx-copy" label="Other agents" closeOnClick={false} aria-expanded={others} onClick={() => setOthers((was) => !was)} data-thread-session-others="">
          <span>{plural(sessions.length - 1, 'other agent')}</span>
          <Icon name={others ? 'chevU' : 'chevD'} size={13} />
        </Menu.Item>
      )}
      {others && sessions.slice(1).map(rows)}
    </div>
  );
}
