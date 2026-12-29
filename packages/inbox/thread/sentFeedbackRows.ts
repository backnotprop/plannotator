/**
 * What a person's sent reply carried, as the quiet list draws it (parts/SentFeedback): one row per answer, action
 * item or comment, read from the stored records, never from the text the agent got (the owner's pick "A · Quiet list").
 *
 * Answers come from the question records (`sentAnswersOf`), action items from theirs (`sentActionsOf`), comments
 * from the annotation records a Send carried (`earlier_annotations` and `sent_message_annotations` on the thread's
 * files route). The comments are drawn from their records only when every record the reply carried is here and is a
 * kind drawn as a row (`sentCommentRecords`); otherwise the reply's feedback is drawn as text, as before, whole.
 * Display only: the stored body and what agents receive never change.
 */
import { inboxCommentPicture, inboxNoteAuthor, inboxVideoWhen, type InboxAnnotationRecord, type InboxAttachment, type InboxMessageWire } from '@plannotator/core/inbox-types';
import type { IconName } from '@plannotator/ui/components/inbox-thread/icons';
import { DEFAULT_QUICK_LABELS } from '@plannotator/ui/utils/quickLabels';
import { whenTime } from '../format';
import { messageAuthorName } from '../scriptAuthor';
import { MESSAGE_DELETION } from '../attachments';
import type { SentAnswerGroup } from '../sentReply';
import { actionRowWords, type ActionRow } from '../components/ReplyAnswers';

/**
 * A sent comment as the thread's files read serves it (packages/shared/inbox/sent-comment-rows.ts): a selection or
 * comment longer than a row shows is cut, and `shown_cut` names which.
 */
export type InboxSentCommentShown = InboxAnnotationRecord & { shown_cut?: { words?: true; quote?: true } };

/**
 * Where a row goes when pressed: a question or action card, a message (with the quoted words, when found), a file
 * (`sent`: the comment was on the version that was sent, as the export's heading says).
 */
export type SentRowJump =
  | { kind: 'question' | 'action'; messageId: string; key: string }
  | { kind: 'message'; messageId: string }
  | { kind: 'quote'; messageId: string; words: string }
  | { kind: 'file'; attachmentId: string; sent?: true };

export interface SentRow {
  id: string;
  icon: IconName;
  /** What it was on: "Q1 <prompt>", the quoted words (`quoted`), a file's name, "At 0:42". One line. */
  anchor: string;
  /** The anchor is words selected in the text: drawn in quotation marks. */
  quoted: boolean;
  /** A quick label's chip. */
  label: { emoji: string; text: string } | null;
  /** The person's words on one line (the row cuts them with an ellipsis). */
  words: string;
  /** The person's words whole, as typed (the Tip). */
  whole: string;
  /** A skip or a Remove this: drawn quieter. */
  muted: boolean;
  /** The pictures and files a comment carried, as small thumbnails (as the comment cards show them). */
  pictures?: { path: string; file: boolean }[];
  jump: SentRowJump | null;
}

export type SentNoun = 'answer' | 'action item' | 'comment';

export interface SentGroup {
  id: string;
  /** "Answers to Claude Code's message, 10:53 AM", "On berth-board.png". */
  title: string;
  noun: SentNoun;
  rows: SentRow[];
  /**
   * The comments on one file: the heading names the file, so its rows do not say the name again (a row with no
   * other place on the file has no anchor), and one comment needs no count.
   */
  file?: true;
  /** One comment on a whole file: drawn as its row alone, which names the file (no heading over it). */
  lone?: true;
}

/**
 * The version a file row opens: the one its comments were on, and the one sent when the file's current bytes cannot
 * be opened now (moved, deleted), as the reply's file heading did (replyFileLinks.ts `replyFeedbackFile`).
 */
export function sentRowFileVersion(jump: { sent?: true }, file: { unavailable: unknown }): 'current' | 'sent' {
  return jump.sent || file.unavailable !== null ? 'sent' : 'current';
}

/** Words on one line: every run of white space one space. Markdown stays as typed (plain text). */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function answerGroups(groups: readonly SentAnswerGroup[]): SentGroup[] {
  return groups.map((g) => ({
    id: `q:${g.messageId}/${g.file?.id ?? ''}`,
    title: `Answers to ${g.name}`,
    noun: 'answer' as const,
    rows: g.answers.map((a) => {
      const pick = a.pick ?? a.answer;
      const note = a.note ?? null;
      const whole = a.skipped || !note ? pick : pick ? `${pick} · ${note}` : note;
      return {
        id: a.id,
        icon: 'question' as const,
        anchor: oneLine(`Q${a.number} ${a.prompt}`),
        quoted: false,
        label: null,
        words: oneLine(whole),
        whole,
        muted: a.skipped,
        jump: { kind: 'question' as const, messageId: a.messageId, key: a.key },
      };
    }),
  }));
}

export function actionGroup(actions: readonly ActionRow[]): SentGroup[] {
  if (actions.length === 0) return [];
  return [
    {
      id: 'actions',
      title: 'Action items',
      noun: 'action item',
      rows: actions.map((a) => {
        // In the words the reply box's action rows use ("Done · Note: …", "Can't do it: …", "Seen done · Your reason: …").
        const whole = actionRowWords(a);
        return {
          id: a.id,
          icon: 'checkCircle' as const,
          anchor: oneLine(`A${a.number} ${a.prompt}`),
          quoted: false,
          label: null,
          words: oneLine(whole),
          whole,
          muted: a.outcome !== 'done',
          // Its row in the message's checklist (`data-action-card`, by key): the id is `<message id>/<key>`.
          jump: { kind: 'action' as const, messageId: a.messageId, key: a.id.slice(a.messageId.length + 1) },
        };
      }),
    },
  ];
}

/**
 * The comment records `reply` carried, when its comments can be drawn from them; null to draw its feedback text as
 * before. Null when the records are not known (not read yet, an older Inbox or linked computer that does not serve
 * them), when none is here (a reply older than its records, another client), when fewer are here than the reply
 * carried (`sent_annotations`, counted by the server from every record: a guided review's or a running app's
 * comments are not served here, so their reply draws as text), or when one is a kind no row draws.
 */
export function sentCommentRecords(reply: InboxMessageWire, records: readonly InboxAnnotationRecord[] | null): InboxAnnotationRecord[] | null {
  if (records === null) return null;
  const seen = new Set<string>();
  const mine = records.filter((r) => r.sent_reply_id === reply.id && r.removed_at === null && !seen.has(r.id) && seen.add(r.id));
  if (mine.length === 0 || reply.sent_annotations !== mine.length) return null;
  if (mine.some((r) => r.guide || r.live || (!r.message && !r.attachment_id))) return null;
  return mine;
}

function quickLabel(text: string): { emoji: string; text: string } {
  return { emoji: DEFAULT_QUICK_LABELS.find((l) => l.text === text)?.emoji ?? '', text };
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/**
 * A sent comment's picture by the reply's attachment it became: its upload went with the Send. Two of one name can't be
 * told apart, so neither is drawn as the other: a file's tile stands for it.
 */
function sentPicture(picture: { path: string; file: boolean }, reply: InboxMessageWire | undefined): { path: string; file: boolean } {
  const upload = inboxCommentPicture(picture.path);
  if (!upload || !reply || picture.file) return picture;
  const named = (reply.attachments ?? []).filter((one) => one.name === upload.file);
  return named.length === 1 ? { path: `${named[0]!.id}/${upload.file}`, file: false } : { ...picture, file: true };
}

/** One comment's row. `file`: the file it is on, or null for a message's text (or a file gone from the thread). */
function commentRow(record: InboxSentCommentShown, file: Pick<InboxAttachment, 'id' | 'name' | 'kind'> | null, reply: InboxMessageWire | undefined): SentRow {
  const a = record.annotation;
  // Words the files read cut to what a row shows (`shown_cut`) end with an ellipsis, in the row and its Tip.
  const ellipsis = (text: string, cut: boolean | undefined) => (cut && text ? `${text}…` : text);
  const text = ellipsis(typeof a.text === 'string' ? a.text.trim() : '', record.shown_cut?.words);
  const original = ellipsis(typeof a.originalText === 'string' ? a.originalText.trim() : '', record.shown_cut?.quote);
  const label = a.isQuickLabel === true && text ? quickLabel(text) : null;
  const deletion = a.type === 'DELETION';
  const whole = label ? '' : deletion ? MESSAGE_DELETION.heading : text;
  const pictures = (Array.isArray(a.images) ? (a.images as { path?: unknown; kind?: unknown }[]) : [])
    .filter((image): image is { path: string; kind?: unknown } => typeof image?.path === 'string' && image.path !== '')
    .map((image) => sentPicture({ path: image.path, file: image.kind === 'file' }, reply));
  const base = { id: record.id, label, words: oneLine(whole), whole, muted: deletion, ...(pictures.length > 0 ? { pictures } : {}) };
  if (record.message) {
    // A cut selection is still found by its start in the message.
    const found = typeof a.originalText === 'string' ? a.originalText.trim() : '';
    return { ...base, icon: 'comment', anchor: oneLine(original), quoted: original !== '', jump: found ? { kind: 'quote', messageId: record.message_id, words: found } : { kind: 'message', messageId: record.message_id } };
  }
  const name = file?.name ?? baseName(record.path);
  const jump: SentRowJump = file ? { kind: 'file', attachmentId: file.id, ...(record.version !== 'current' ? { sent: true as const } : {}) } : { kind: 'message', messageId: record.message_id };
  if (file?.kind === 'image') return { ...base, icon: 'photo', anchor: name, quoted: false, jump };
  if (file?.kind === 'video') {
    const when = inboxVideoWhen(a);
    return { ...base, icon: 'film', anchor: when === null ? name : `At ${when}`, quoted: false, jump };
  }
  return { ...base, icon: 'doc', anchor: original ? oneLine(original) : name, quoted: original !== '', jump };
}

/**
 * The comments, one group per message or file they are on, in the order the agent's text has them: comments on
 * agents' messages, then on the person's own, then on files, each in thread order. A message's comments follow
 * the words they quote in it (those not found in its stored text after, as they were made); a file's, as made.
 * A message or file no longer in the thread still draws, named as its record stores it.
 */
export function commentGroups(records: readonly InboxAnnotationRecord[], messages: readonly InboxMessageWire[], files: readonly Pick<InboxAttachment, 'id' | 'name' | 'kind'>[], nameOf: (message: InboxMessageWire) => string = (m) => messageAuthorName(m as never)): SentGroup[] {
  const order = new Map(messages.map((m, i) => [m.id, i] as const));
  const byId = new Map(messages.map((m) => [m.id, m] as const));
  const groups = new Map<string, { group: SentGroup; rank: number; records: InboxAnnotationRecord[] }>();
  for (const record of records) {
    const target = byId.get(record.message_id);
    const at = order.get(record.message_id) ?? messages.length;
    let key: string;
    let title: string;
    let rank: number;
    if (record.message) {
      const own = target?.author.kind === 'person';
      const when = whenTime(target?.created_at ?? record.message.at);
      key = `m:${record.message_id}`;
      title = own && !inboxNoteAuthor(target) ? `On your message, ${when}` : `On ${target ? nameOf(target) : 'the agent'}'s message, ${when}`;
      rank = (own ? 1 : 0) * 1e6 + at;
    } else {
      const file = files.find((f) => f.id === record.attachment_id);
      key = `a:${record.attachment_id || record.path}`;
      title = `On ${file?.name ?? baseName(record.path)}`;
      rank = 2e6 + at;
    }
    const hit = groups.get(key) ?? { group: { id: key, title, noun: 'comment' as const, rows: [] }, rank, records: [] };
    hit.records.push(record);
    groups.set(key, hit);
  }
  return [...groups.values()]
    .sort((x, y) => x.rank - y.rank)
    .map(({ group, records: list }) => {
      const body = group.id.startsWith('m:') ? (byId.get(group.id.slice(2))?.body ?? '') : '';
      const place = (r: InboxAnnotationRecord) => {
        const words = typeof r.annotation.originalText === 'string' ? r.annotation.originalText.trim() : '';
        const index = body && words ? body.indexOf(words) : -1;
        return index < 0 ? Number.MAX_SAFE_INTEGER : index;
      };
      const sorted = body ? list.map((r, i) => ({ r, i, at: place(r) })).sort((x, y) => x.at - y.at || x.i - y.i).map((x) => x.r) : list;
      const rows = sorted.map((r) => commentRow(r, r.message ? null : (files.find((f) => f.id === r.attachment_id) ?? null), r.sent_reply_id ? byId.get(r.sent_reply_id) : undefined));
      if (!group.id.startsWith('a:')) return { ...group, rows };
      // A file's name is said once: a lone comment on the whole file is one row that names it; otherwise the heading
      // names it and a row says only where on the file it is (a moment, quoted words), or nothing more.
      const name = group.title.slice('On '.length);
      const onWhole = (row: SentRow) => !row.quoted && row.anchor === name;
      if (rows.length === 1 && onWhole(rows[0]!)) return { ...group, rows, file: true as const, lone: true as const };
      return { ...group, rows: rows.map((row) => (onWhole(row) ? { ...row, anchor: '' } : row)), file: true as const };
    });
}

/**
 * What a sent reply draws as rows: the answers and action items it carried (each from its records, as before), and
 * its comments when the reply has feedback text and its comments come from their records (`comments`, else null);
 * comments from records with no feedback text in the body are not drawn (the agent never got them). No groups:
 * the reply is drawn exactly as before. `commentsAsRows` false with feedback text: that text is drawn as before,
 * whole, after the rows; a group is never drawn half from records and half from text.
 */
export function sentFeedbackGroups(input: { answers: readonly SentAnswerGroup[]; actions: readonly ActionRow[]; comments: readonly SentGroup[] | null; feedbackText: boolean }): { groups: SentGroup[]; commentsAsRows: boolean } {
  const commentsAsRows = input.feedbackText && input.comments !== null && input.comments.length > 0;
  return { groups: [...answerGroups(input.answers), ...actionGroup(input.actions), ...(commentsAsRows ? input.comments! : [])], commentsAsRows };
}

/** The name "What <agent> got" uses: the agent the reply went to, else the one it answers. */
export function replyAgentName(reply: InboxMessageWire, messages: readonly InboxMessageWire[], addressed: (host: string, session: string | null | undefined) => string): string {
  if (reply.to) return addressed(reply.to.host, reply.to.session);
  const asked = reply.reply_to ? messages.find((m) => m.id === reply.reply_to) : undefined;
  return asked && asked.author.kind === 'agent' ? messageAuthorName(asked as never) : 'the agent';
}
