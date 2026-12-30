/**
 * The face beside a thread's title in its bar (the owner's pick B, 2026-12-16): the agent the thread belongs to, 30 px
 * beside a 17 px title (inbox.css `.ib-tface`). It stays that agent's while others write; their messages carry their
 * own. The same icon as the messages' (icons.tsx `AuthorMark`) with what theirs carried: the status mark, its hover
 * card, the cloud place badge (boat, Conductor), and here the words a screen reader says.
 * An own start's agent draws its letter tile, as its messages would (parts/ownStartMark.tsx). The box is fixed, so a
 * face that loads late or a status that changes moves nothing.
 *
 * It alone shows what its agent is doing: the messages' icons stay still (parts/MessageHead.tsx `HeadMark`).
 */
import { inboxHostName, type InboxAuthor, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { rexMarkWords, useRexMarkOf } from '../agents/rexMark';
import { AuthorMark } from '../icons';
import { OwnStartTile, useOwnStartName } from '../parts/ownStartMark';

/**
 * Whose face: the agent that started the thread, else the one its first words were sent to (its own message's author
 * when it has written, for its name and computer). Read from the first messages only, so it never changes as others write.
 */
export function titleFaceAuthor(messages: readonly InboxMessageWire[] | undefined): InboxAuthor | null {
  if (!messages?.length || messages.some((m) => m.super_event)) return null; // a Super thread keeps its own look
  for (const m of messages) {
    if (m.author.kind === 'agent') return m.author;
    const to = m.to;
    if (!to) continue;
    const own = messages.find((x) => x.author.kind === 'agent' && x.author.session === to.session);
    return own?.author ?? { kind: 'agent', host: to.host, session: to.session, name: null, ...(to.machine ? { machine: to.machine } : {}) };
  }
  return null;
}

export function TitleFace({ author }: { author: InboxAuthor }) {
  const agent = author.kind === 'agent' ? author : null;
  const rex = useRexMarkOf(agent?.session ?? null);
  const own = useOwnStartName(agent?.session ?? null);
  return (
    <span className="ib-tface" data-title-face="">
      {own ? <OwnStartTile name={own} session={agent?.session ?? null} /> : <AuthorMark author={author} big status />}
      <span className="ib-sr">{`${own ?? (agent?.host ? inboxHostName(agent.host) : 'Agent')}${rex ? `, ${rexMarkWords(rex)}` : ''}. `}</span>
    </span>
  );
}
