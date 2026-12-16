/**
 * The face beside a thread's title in its bar (the owner's pick B, 2026-12-16): the agent a reply goes to, 30 px beside
 * a 17 px title (inbox.css `.ib-tface`). The same icon as the messages' (icons.tsx `AuthorMark`) with what theirs
 * carried: the status mark, its hover card, the linked computer's badge, and here the words a screen reader says.
 * The box is fixed, so a face that loads late or a status that changes moves nothing.
 *
 * In a thread one agent writes, its messages draw no face of their own: this one says who it is (thread/soleFace.ts).
 */
import { inboxHostName, inboxWordsMessage, type InboxAuthor, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { rexMarkWords, useRexMarkOf } from '../agents/rexMark';
import { AuthorMark } from '../icons';
import { answersItself } from '../sendTargets';

/** Whose face: the author of the message the person's words answer, else whom that reply went to, else none. */
export function titleFaceAuthor(messages: readonly InboxMessageWire[] | undefined): InboxAuthor | null {
  if (!messages?.length || messages.some((m) => m.super_event)) return null; // a Super thread keeps its own look
  const m = inboxWordsMessage(messages, answersItself);
  if (m?.author.kind === 'agent') return m.author;
  if (m?.to) return { kind: 'agent', host: m.to.host, session: m.to.session, name: null, ...(m.to.machine ? { machine: m.to.machine } : {}) };
  return messages.findLast((x) => x.author.kind === 'agent')?.author ?? null;
}

export function TitleFace({ author }: { author: InboxAuthor }) {
  const agent = author.kind === 'agent' ? author : null;
  const rex = useRexMarkOf(agent?.session ?? null);
  return (
    <span className="ib-tface" data-title-face="">
      <AuthorMark author={author} big />
      <span className="ib-sr">{`${agent?.host ? inboxHostName(agent.host) : 'Agent'}${rex ? `, ${rexMarkWords(rex)}` : ''}. `}</span>
    </span>
  );
}
