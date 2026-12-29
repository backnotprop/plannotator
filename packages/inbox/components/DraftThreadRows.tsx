/**
 * The Drafts view's lead (listDraftsView.ts): the unsent new threads under "New threads", and the "Replies" heading over
 * the list's own rows after them. A new thread's row is the list's three-line row: whom it is for, its name, the start
 * of its words. It carries its draft's id as a thread's row does its thread's, so the arrow keys and J / K stop on it.
 */
import type { DraftView } from '../api';
import { heldWhy, heldWords } from '../compose/heldForms';
import { draftSnippet, hostLabel, subjectPreview } from '../compose/model';
import { shortTime, whenTime } from '../format';
import { HostMark, Icon } from '../icons';
import { SayListRows } from '../listRows';
import { rowMatchesTitle, titleWords } from '../listTitleFilter';
import { useTitleFilterTextWhen } from '../listTitleFilterStore';
import type { InboxListRow } from '@plannotator/core/inbox-types';

export interface DraftThreadsLead {
  drafts: readonly DraftView[];
  /** The list has replies to show under it. */
  replies: boolean;
}

export const NEW_THREAD = 'New thread';

/** An unsent new thread's title: the name typed for it, else its first words, else "New thread". */
export const draftTitle = (draft: Pick<DraftView, 'body' | 'thread_name' | 'files'>): string =>
  draft.thread_name?.trim() || subjectPreview(draft.body, draft.files.map((file) => file.name)) || NEW_THREAD;

function DraftRow({ draft, phone, selected, onOpen }: { draft: DraftView; phone: boolean; selected: boolean; onOpen: (draft: DraftView, opener: HTMLElement) => void }) {
  const title = draftTitle(draft);
  const agent = draft.to ? hostLabel(draft.to.host) : 'No agent';
  const project = draft.project?.name ?? draft.to?.project_name ?? null;
  // The title is the draft's own name: every word of the message is news then, its first line too.
  const words = draft.thread_name?.trim() ? draft.body.replace(/\s+/g, ' ').trim() : draftSnippet(draft.body);
  const why = heldWhy(draft);
  return (
    <button
      type="button"
      className={`${phone ? 'ib-mrow' : 'ib-nrow'} ib-dtrow${selected ? ' ib-sel' : ''}`}
      aria-current={selected ? 'true' : undefined}
      data-thread-id={draft.id}
      data-draft-thread=""
      aria-label={`Draft: ${title}. ${agent}${project ? ` in ${project}` : ''}. ${why ? heldWords(why) : `Saved ${whenTime(draft.updated_at)}`}`}
      onClick={(event) => onOpen(draft, event.currentTarget)}
    >
      <span className={phone ? 'ib-m1' : 'ib-l1'}>
        <span className="ib-from ib-lead">
          <span className="ib-atile">{draft.to ? <HostMark host={draft.to.host} agent={draft.to.session} /> : <Icon name="doc" size={13} />}</span>
          <span className="ib-p">
            {agent}
            {project && (
              <>
                {' · '}
                <bdi>{project}</bdi>
              </>
            )}
          </span>
        </span>
        <span className="ib-t">{shortTime(draft.updated_at)}</span>
      </span>
      <span className={phone ? 'ib-m2' : 'ib-title'} dir="auto">
        {title}
      </span>
      {(why || words) && (
        <span className={phone ? 'ib-m3' : 'ib-l3'}>
          <span className={why ? 'ib-pv ib-dtheld' : 'ib-pv'} dir="auto" title={why ? heldWords(why) : undefined} data-draft-held={why?.lead}>
            {why ? heldWords(why) : words}
          </span>
        </span>
      )}
    </button>
  );
}

export function DraftThreadRows({ lead, phone, openId, onOpen }: { lead: DraftThreadsLead | null; phone: boolean; /** The draft open beside the list: its row is lit. */ openId: string | null; onOpen: (draft: DraftView, opener: HTMLElement) => void }) {
  // Filter by typing narrows them as it does the rows under them.
  const words = titleWords(useTitleFilterTextWhen(lead !== null));
  if (!lead) return null;
  const drafts = words.length ? lead.drafts.filter((draft) => rowMatchesTitle({ thread_name: draftTitle(draft), subject: null } as InboxListRow, words)) : lead.drafts;
  return (
    <>
      <SayListRows part="drafts" groups={() => [{ at: 'drafts', name: 'New threads', head: null, ids: drafts.map((draft) => draft.id) }]} />
      {drafts.length > 0 && (
        <div className="ib-group" data-section-id="drafts" role="group" aria-label="New threads">
          <div className="ib-band ib-dth">
            New threads <span className="ib-n">{drafts.length}</span>
          </div>
          {drafts.map((draft) => (
            <DraftRow key={draft.id} draft={draft} phone={phone} selected={openId === draft.id} onOpen={onOpen} />
          ))}
        </div>
      )}
      {lead.replies && (
        <div className="ib-band ib-dth" data-drafts-replies="">
          Replies
        </div>
      )}
    </>
  );
}
