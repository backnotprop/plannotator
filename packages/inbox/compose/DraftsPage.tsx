import type { ReactNode } from 'react';
import type { InboxReplyDraftRow } from '@plannotator/core/inbox-types';
import type { DraftView } from '../api';
import { shortTime, whenTime } from '../format';
import { rowAgentName, rowWho } from '../scriptAuthor';
import { AuthorMark, HostMark, Icon } from '../icons';
import { DraftLabel, rowUnsent, unsentWords } from '../components/DraftLabel';
import { Tip } from '../components/Tip';
import { SidebarTrigger } from '../shell/sidebar';
import { draftChip, draftSnippet, hostLabel, subjectPreview } from './model';

/**
 * Drafts (compose): messages the person started and did not send, newest
 * saved first, and a delete with Undo (the window's one toast). A row reopens
 * its draft in compose. A draft never sends itself.
 *
 * The rows are the Inbox list's (the owner, 2026-12-01: "condense and compact
 * down"): its header, its three-line row's shell and line 1 (the agent's tile,
 * whom it is for, the saved time at the right), the title and the grey preview
 * on one line under it as a wide row draws them; on a phone the phone row's
 * lines. A draft addressed to a session says whether that session is live or
 * has ended, quietly, at the line's end; one with no agent says nothing more.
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
        <SidebarTrigger />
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
                    className={`${phone ? 'ib-mrow' : 'ib-nrow'} ib-draft-open`}
                    onClick={() => onOpenReply(row)}
                    aria-label={`Open thread: ${subject}. Draft: ${unsentWords(rowUnsent(unsent), false)}.${unsent.reply_at ? ` Saved ${whenTime(unsent.reply_at)}` : ''}`}
                  >
                    <DraftLines
                      phone={phone}
                      mark={<AuthorMark author={rowWho(row, row.author)} />}
                      to={
                        <>
                          Reply to <b>{rowAgentName(row, row.author)}</b> in <bdi>{row.project.name}</bdi>
                        </>
                      }
                      when={unsent.reply_at ? `Saved ${shortTime(unsent.reply_at)}` : null}
                      subject={subject}
                      snippet={row.reply_preview || null}
                      end={<DraftLabel unsent={unsent} />}
                    />
                  </button>
                </div>
              );
            })}
          </div>
          {list.length > 0 && <h2 className="ib-drafts-h">Messages</h2>}
        </>
      )}
      {drafts && list.length === 0 && replies.length === 0 && <p className="ib-drafts-empty">No drafts. Closing a message you did not send asks whether to keep it here.</p>}
      <div className="ib-drafts-list" role="list">
        {list.map((draft) => {
          const written = subjectPreview(draft.body);
          const subject = written ?? '(no words yet)';
          const files = draft.files.length;
          return (
            <div className="ib-draft" role="listitem" key={draft.id} data-draft-id={draft.id} data-draft-status={draft.status}>
              <button
                type="button"
                className={`${phone ? 'ib-mrow' : 'ib-nrow'} ib-draft-open`}
                onClick={(event) => onOpen(draft, event.currentTarget)}
                aria-label={`Open draft: ${subject}. ${draftChip(draft)}. Saved ${whenTime(draft.updated_at)}`}
              >
                <DraftLines
                  phone={phone}
                  mark={draft.to ? <HostMark host={draft.to.host} agent={draft.to.session} /> : <Icon name="doc" size={13} />}
                  to={<DraftTo draft={draft} />}
                  when={`Saved ${shortTime(draft.updated_at)}`}
                  subject={subject}
                  empty={written === null}
                  snippet={draftSnippet(draft.body) || null}
                  end={
                    <>
                      <SessionState draft={draft} />
                      {files > 0 && (
                        <span className="ib-draft-files" data-draft-files={files}>
                          <Icon name="clip" size={12} /> {files}
                        </span>
                      )}
                    </>
                  }
                />
              </button>
              <Tip content="Delete draft">
                <button type="button" className="ib-draft-del" aria-label={`Delete draft: ${subject}`} onClick={() => onDelete(draft)} data-draft-delete="">
                  <Icon name="trash" size={phone ? 17 : 15} />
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
 * The session a draft is addressed to: live or ended, a mark and its words in the line's quiet grey (the list's
 * "Session ended" look). A draft with no agent has none: line 1 says "No agent" already.
 */
function SessionState({ draft }: { draft: DraftView }) {
  if (!draft.to || draft.status === 'none') return null;
  return (
    <span className={`ib-draft-st ${draft.status === 'live' ? 'ib-draft-live' : 'ib-gone'}`} data-draft-chip={draft.status}>
      {draftChip(draft)}
    </span>
  );
}

/**
 * A row's lines, inside its button. A computer: the list's three-line row's line 1 (`.ib-l1`: the 20 px tile, the
 * words, the time), then the title and the grey preview on one line with the row's end after them. A phone: the
 * phone row's lines (`.ib-m1`, `.ib-m2`, `.ib-m3`), the end beside the title when there is no preview.
 */
function DraftLines({ phone, mark, to, when, subject, empty = false, snippet, end }: { phone: boolean; mark: ReactNode; to: ReactNode; when: string | null; subject: string; empty?: boolean; snippet: string | null; end: ReactNode }) {
  const lead = (
    <span className="ib-from ib-lead">
      <span className="ib-p ib-draft-to" dir="auto">
        {to}
      </span>
      <span className="ib-atiles" aria-hidden="true">
        <span className="ib-atile">{mark}</span>
      </span>
    </span>
  );
  const time = when ? <span className="ib-t ib-draft-when">{when}</span> : null;
  const title = (
    <span className={`${phone ? 'ib-m2 ' : ''}ib-draft-s`} dir="auto" data-draft-empty={empty ? '' : undefined}>
      {subject}
    </span>
  );
  const preview = snippet ? (
    <span className="ib-pv ib-draft-sn" dir="auto">
      {snippet}
    </span>
  ) : null;
  if (phone) {
    return (
      <>
        <span className="ib-m1">
          {lead}
          {time}
        </span>
        {title}
        <span className="ib-m3">
          {preview}
          {end}
        </span>
      </>
    );
  }
  return (
    <>
      <span className="ib-l1">
        {lead}
        {time}
      </span>
      <span className="ib-draft-l2">
        {title}
        {preview}
        <span className="ib-draft-end">{end}</span>
      </span>
    </>
  );
}
