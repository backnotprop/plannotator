/**
 * The face beside a thread's title in its bar (design trial, 2026-12-16): the agent a reply goes to, as a coordinator's
 * chat has its face beside its name (coordinator/CoordinatorPresence.tsx `CoordinatorTitle`). The same icon as the
 * messages' (icons.tsx `AuthorMark`), its status mark included, a size up. The box is fixed, so a face that loads late
 * or a status that changes moves nothing.
 *
 * Trial switch, for the pictures only: localStorage `ib-title-face` = off | A | B | C (inbox.css `.ib-tface`).
 */
import { inboxWordsMessage, type InboxAuthor, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { AuthorMark } from '../icons';
import { answersItself } from '../sendTargets';

export type TitleFaceLook = 'off' | 'A' | 'B' | 'C';

export function titleFaceLook(): TitleFaceLook {
  try {
    const v = localStorage.getItem('ib-title-face');
    return v === 'off' || v === 'A' || v === 'C' ? v : 'B';
  } catch {
    return 'B';
  }
}

/** Whose face: the author of the message the person's words answer, else whom that reply went to, else none. */
export function titleFaceAuthor(messages: readonly InboxMessageWire[] | undefined): InboxAuthor | null {
  if (!messages?.length) return null;
  const m = inboxWordsMessage(messages, answersItself);
  if (m?.author.kind === 'agent') return m.author;
  if (m?.to) return { kind: 'agent', host: m.to.host, session: m.to.session, name: null, ...(m.to.machine ? { machine: m.to.machine } : {}) };
  return messages.findLast((x) => x.author.kind === 'agent')?.author ?? null;
}

export function TitleFace({ author, look }: { author: InboxAuthor; look: TitleFaceLook }) {
  return (
    <span className="ib-tface" data-tface={look} data-title-face="">
      <AuthorMark author={author} big />
    </span>
  );
}
