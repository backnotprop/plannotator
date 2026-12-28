import type { ReactNode } from 'react';
import type { InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import type { DraftView } from '../api';
import { shortTime, whenTime } from '../format';
import { rowAgentName, rowWho } from '../scriptAuthor';
import { AuthorMark, HostMark, Icon } from '../icons';
import { DraftLabel, rowUnsent, unsentWords } from '../components/DraftLabel';
import { Tip } from '../components/Tip';
import { PhoneSidebarTrigger } from '../shell/sidebar';
import { heldWhy, heldWords } from './heldForms';
import { NO_DRAFTS_WORDS, draftChip, draftSnippet, hostLabel, subjectPreview } from './model';
import { countUsage } from '../usageApi';

export { DraftThreadRows } from '../components/DraftThreadRows';

/**
 * A compose draft the person deleted (a row's delete here, or compose's Delete draft; both land in the window's
 * one delete, App's `deleteDraft`): counted once for the anonymous usage totals (`inbox.drafts.discarded`), and
 * the change that takes it out of the drafts list.
 */
export function draftThrownAway(id: string): (drafts: DraftView[]) => DraftView[] {
  countUsage('inbox.drafts.discarded');
  return (drafts) => drafts.filter((d) => d.id !== id);
}

/**
 * Drafts (compose): messages the person started and did not send, newest
 * saved first, and a delete with Undo (the window's one toast). A row reopens
 * its draft in compose. A draft never sends itself.
 *
 * A row (the owner, 2026-12-01: lighter than before, sized as the rest of the
 * Inbox, but the bold title kept): the list's 20 px agent tile, then three
 * lines (whom it is for, the title in the list's unread weight, the grey start
 * of the words on a line of its own), and at the right the saved time, over
 * "That session ended" when the session it is addressed to has ended (a live
 * one, or no agent, says nothing more). Delete is always there, at the row's
 * end.
 */
export function DraftsPage({
  drafts,
  error,
  phone,
  onOpen,
  onDelete,
  onCompose,
  replies = [],
  onOpenReply,
}: {
  /**
   * Open threads holding unsent work (approval "inbox-reply-drafts"): reply
   * words, picks, comments. Listed above the messages; a row opens its thread.
   */
  replies?: readonly InboxReplyDraftRow[];
  onOpenReply?: (row: InboxReplyDraftRow) => void;
  drafts: readonly DraftView[] | null;
  error: string | null;
  phone: boolean;
  onOpen: (draft: DraftView, opener: HTMLElement) => void;
  onDelete: (draft: DraftView) => void;
  onCompose: (opener: HTMLElement) => void;
}) {
  const list = drafts ?? [];
  return (
    <section className="ib-dpage ib-drafts" aria-label="Drafts" data-drafts-page="">
      <div className="ib-dh">
        <PhoneSidebarTrigger />
        <h1 tabIndex={-1}>Drafts</h1>
        {phone && (
          <button type="button" className="ib-lhead-compose" aria-label="New message" aria-haspopup="dialog" onClick={(event) => onCompose(event.currentTarget)}>
            <Icon name="compose" size={20} />
          </button>
        )}
      </div>
      {error && <div className="ib-error">{error}</div>}
      {replies.length > 0 && onOpenReply && (
        <>
          <h2 className="ib-drafts-h">Replies not sent</h2>
          <div className="ib-drafts-list" role="list" aria-label="Replies not sent" data-reply-drafts="">
            {replies.map((row) => {
              const unsent = row.unsent!;
              const subject = row.subject ?? '(no subject)';
              return (
                <div className="ib-draft" role="listitem" key={row.thread_id} data-reply-draft={row.thread_id}>
                  <button
                    type="button"
                    className="ib-draft-open"
                    onClick={() => onOpenReply(row)}
                    aria-label={`Open thread: ${subject}. Draft: ${unsentWords(rowUnsent(unsent), false)}.${unsent.reply_at ? ` Saved ${whenTime(unsent.reply_at)}` : ''}`}
                  >
                    <DraftLines
                      mark={<AuthorMark author={rowWho(row, row.author)} />}
                      to={
                        <>
                          Reply to <b>{rowAgentName(row, row.author)}</b> in <bdi>{row.project.name}</bdi>
                        </>
                      }
                      when={unsent.reply_at ? <>Saved {shortTime(unsent.reply_at)}</> : null}
                      subject={subject}
                      snippet={row.reply_preview || null}
                      state={<DraftLabel unsent={unsent} />}
                    />
                  </button>
                </div>
              );
            })}
          </div>
          {list.length > 0 && <h2 className="ib-drafts-h">Messages</h2>}
        </>
      )}
      {drafts && list.length === 0 && replies.length === 0 && <p className="ib-drafts-empty">{NO_DRAFTS_WORDS}</p>}
      <div className="ib-drafts-list" role="list">
        {list.map((draft) => {
          const written = subjectPreview(draft.body);
          const subject = written ?? '(no words yet)';
          const files = draft.files.length;
          const why = heldWhy(draft);
          return (
            <div className="ib-draft" role="listitem" key={draft.id} data-draft-id={draft.id} data-draft-status={draft.status}>
              <button type="button" className="ib-draft-open" onClick={(event) => onOpen(draft, event.currentTarget)} aria-label={`Open draft: ${subject}.${draft.to && draft.status === 'ended' ? ` ${draftChip(draft)}.` : ''} ${why ? heldWords(why) : `Saved ${whenTime(draft.updated_at)}`}`}>
                <DraftLines
                  mark={draft.to ? <HostMark host={draft.to.host} agent={draft.to.session} /> : <Icon name="doc" size={13} />}
                  to={<DraftTo draft={draft} />}
                  when={
                    <>
                      {why ? <span className="ib-dtheld" data-draft-held={why.lead}>{why.lead}</span> : <>Saved {shortTime(draft.updated_at)}</>}
                      {files > 0 && (
                        <span className="ib-draft-files" data-draft-files={files}>
                          {' · '}
                          <Icon name="clip" size={12} /> {files}
                        </span>
                      )}
                    </>
                  }
                  subject={subject}
                  empty={written === null}
                  snippet={why ? heldWords(why) : draftSnippet(draft.body) || null}
                  state={<SessionState draft={draft} />}
                />
              </button>
              <Tip content="Delete draft">
                <button type="button" className="ib-draft-del" aria-label={`Delete draft: ${subject}`} onClick={() => onDelete(draft)} data-draft-delete="">
                  <Icon name="trash" size={17} />
                </button>
              </Tip>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Line 1's words: whom the draft is for and where, or that it has no agent. */
function DraftTo({ draft }: { draft: DraftView }) {
  if (!draft.to) {
    return (
      <>
        No agent
        {draft.project ? (
          <>
            {' · '}
            <bdi>{draft.project.name}</bdi>
          </>
        ) : null}
      </>
    );
  }
  return (
    <>
      To <b>{hostLabel(draft.to.host)}</b>
      {draft.to.project_name ? (
        <>
          {' '}
          in <bdi>{draft.to.project_name}</bdi>
        </>
      ) : null}
      {draft.to.started_at ? ` · started ${whenTime(draft.to.started_at)}` : ''}
    </>
  );
}

/**
 * The session a draft is addressed to, only once it has ended: the list's ring and "That session ended" in the quiet
 * grey. A live session says nothing (the owner, 2026-12-01: only an ended session is worth showing), and the row's
 * name says what is shown, no more. A draft with no agent has none: line 1 says "No agent" already.
 */
function SessionState({ draft }: { draft: DraftView }) {
  if (!draft.to || draft.status !== 'ended') return null;
  return (
    <span className="ib-draft-st ib-gone" data-draft-chip={draft.status}>
      {draftChip(draft)}
    </span>
  );
}

/**
 * A row's words, inside its button: the agent's tile, then the three lines (whom it is for; the title; the grey start
 * of the words, only when there are words past the title), then at the right the saved time over the session's state.
 * A phone keeps the lines and moves the right side under them, as one quiet line.
 */
function DraftLines({ mark, to, when, subject, empty = false, snippet, state }: { mark: ReactNode; to: ReactNode; when: ReactNode; subject: string; empty?: boolean; snippet: string | null; state: ReactNode }) {
  return (
    <>
      <span className="ib-atile ib-draft-tile">{mark}</span>
      <span className="ib-draft-t">
        <span className="ib-draft-to" dir="auto">
          {to}
        </span>
        <span className="ib-draft-s" dir="auto" data-draft-empty={empty ? '' : undefined}>
          {subject}
        </span>
        {snippet && (
          <span className="ib-draft-sn" dir="auto">
            {snippet}
          </span>
        )}
      </span>
      <span className="ib-draft-meta">
        {when && <span className="ib-draft-when">{when}</span>}
        {state}
      </span>
    </>
  );
}
