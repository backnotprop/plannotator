import { isPersonAuthor } from '@plannotator/core/inbox-types';
import { useLayoutEffect } from 'react';
import { forgetReply, keepReply, keptReplies, pressOrder, type KeptReply } from './keptReplies';
import type { InboxMessageWire, InboxReplyQuote, InboxThread } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { InboxApiError, type TagMode, type ThreadModel } from '../api';
import type { ReplyInput, useSendReply } from '../data/actions/send';
import type { useSendsDrawn } from '../data/actions/sendDraw';
import { replyLanded } from '../data/actions/sendLanded';
import type { PickQueue } from '../pickQueue';
import type { useComposeFiles } from '../compose/ComposeFiles';
import { replyFileOut, replyWaitsForFiles, uploadsWent } from '../replyDraft';
import { quoteToSend } from '../replyQuote';
import { latestBy } from '../replyRecipients';
import { sendFailure } from '../sendFailure';
import { sendTargetsOf, wordsMessage } from '../sendTargets';
import { INBOX_REPLY_SKILL_AUDIENCE, inboxSkillsBlock, withSkillsBlock } from '../skills';
import { recipientTag, sendTagsByTarget, type TagOption } from '../tags';
import { replyWordsWithMentions } from '../threadMentions';
import { newUuid } from '../uuid';
import { START_NOT_HERE, type StartToSend } from './newAgents';
import { pendingReply } from './pendingReply';
import { queueReply, withPicks } from './replyQueue';
import { filesNotSent, sendable, sendFilesOf, type SendFiles } from './sendFiles';

interface NextReply {
  thread: InboxThread;
  nameOf: (m: InboxMessageWire) => string;
  words: string;
  quote: InboxReplyQuote | null;
  files: SendFiles;
  recipient?: { session: string; host?: string };
  picks: Set<string>;
  pending: ReadonlyMap<string, QuestionAnswer | null>;
  saves: PickQueue;
  tags: readonly string[];
  /** The picks that stand in the words, the reply's own agent among them. */
  typedTags: readonly string[];
  tagOptions: readonly TagOption[] | null;
  mode: TagMode;
  /** The new agents the words name (newAgents.ts). */
  starts: readonly StartToSend[];
  skillFilter: Parameters<typeof inboxSkillsBlock>[3];
  linked: boolean;
  draw: ReturnType<typeof useSendsDrawn>['drawSend'];
  post: ReturnType<typeof useSendReply>['mutateAsync'];
  onSentRead?: (read: ThreadModel) => Promise<boolean>;
  onSentThere?: (messageId: string) => Promise<void>;
  onChanged: () => Promise<void>;
}

/** This editor has no server draft to claim or clear. Capture the destination and
 * contents in the click, before the first reply resets the box. A retry uses
 * exactly the same requests and keys, even if the user has moved on. */
export function sendNextReply(next: NextReply) {
  const { words, files, recipient, picks } = next;
  const uploads = files.shown;
  const shown = withPicks(next.thread, next.pending, picks);
  const quote = words ? quoteToSend(next.quote, shown.messages) : undefined;
  const preview = pendingReply(shown, words, next.pending, uploads, next.nameOf, quote, undefined, recipient);
  const aimed = recipient && latestBy(shown, recipient.session);
  const target = aimed ?? wordsMessage(shown);
  const carries = !!words || uploads.length > 0;
  const targets = sendTargetsOf(shown, new Set(), target);
  const parts = targets.filter(t => t.questions.length);
  const to = !aimed && recipient;
  const plain = targets.at(-1)!;
  if (carries && (!plain.questions.length || to)) parts.push({ ...plain, questions: [] });
  const owner = target.author.kind === 'agent' ? target.author.session : null;
  const tagTargets = [{ id: preview.key, owner: recipient?.session ?? owner ?? null }];
  const ownTag = recipientTag(tagTargets, next.typedTags, new Map(), next.tagOptions);
  const tags = sendTagsByTarget(tagTargets, next.tags, new Map(), next.tagOptions, next.mode).get(preview.key);
  const expanded = replyWordsWithMentions(shown.thread_id, words);
  const requests = parts.map(({ message, questions }, index) => {
    const last = index === parts.length - 1;
    const input: ReplyInput = {
      idempotency_key: last ? preview.key : newUuid(),
      // The card may still be waiting for its save when the window closes.
      // Carry that answer in the request at the revision the person saw.
      questions: questions.map(q => {
        const id = (q.message_id ?? message.id) + '/' + q.key;
        const answer = next.pending.get(id);
        return answer ? { ...q, answer } : q;
      }),
      words: last ? expanded : '',
      ...(last && quote ? { quote } : {}),
      ...(last && uploads.length && !files.waiting.length ? { uploads: uploads.map(f => f.upload_id) } : {}),
      ...(last && tags?.length ? { tags } : {}),
      ...(last ? ownTag : {}),
      ...(last && next.starts.length ? { starts: [...next.starts] } : {}),
      ...(last && carries && to ? { to } : {}),
      ...(last && !next.linked ? { with_thread: true } : {}),
    };
    return { messageId: message.id, input };
  });

  const saved: KeptReply = {
    at: pressOrder(), preview: { key: preview.key, message: preview.message, words, answers: preview.answers },
    writing: [...preview.writing], requests, ...(files.waiting.length ? { waiting: files.waiting } : {}),
    picks: shown.messages.flatMap(m => (m.questions ?? []).map(q => [m.id + '/' + q.key, q.answer ?? null] as [string, QuestionAnswer | null])),
  };
  if (!keepReply(saved)) return false;
  deliver(next, saved, shown, false, files);
  return true;
}

type Delivery = Pick<NextReply, 'linked' | 'draw' | 'post' | 'onChanged' | 'onSentRead' | 'onSentThere' | 'saves' | 'skillFilter'>;

/** A page that went took the files still uploading with it: the reply it kept is shown, and sent, without them. */
function withoutLostFiles(saved: KeptReply): KeptReply {
  const { message } = saved.preview;
  const attachments = message.attachments?.filter(a => a.sent_sha256);
  const last = saved.requests.at(-1)!;
  last.input.uploads = attachments?.length ? attachments.map(a => a.id) : undefined;
  return { ...saved, preview: { ...saved.preview, message: { ...message, attachments } } };
}

function deliver(next: Delivery, kept: KeptReply, shown: InboxThread, recovered: boolean, files?: SendFiles) {
  const saved = recovered && kept.waiting ? withoutLostFiles(kept) : kept;
  const { preview, requests, picks } = saved;
  const { words, key } = preview;
  const forget = () => forgetReply(shown.thread_id, key);
  const dismiss = () => { forget(); drawing.stopped(); };
  const retry = () => submit(true);
  const drawing = next.draw({
    ...preview, queued: true, leaving: true, writing: new Set(saved.writing),
    failed: recovered ? { line: saved.waiting ? filesNotSent(saved.waiting) : saved.prepared ? 'Delivery not confirmed.' : 'Not sent.', retry, dismiss } : undefined,
  });
  let active = false;
  let sent = saved.sent ?? 0;
  function submit(again = false) {
    if (active) return;
    active = true;
    if (again) drawing.failure();
    // Asked for here, not in its turn: a retry uploads again while the replies before it leave.
    const arriving = files && saved.waiting ? files.arrive() : null;
    if (arriving) replyWaitsForFiles(arriving);
    void queueReply(shown.thread_id, async () => {
      let release: (() => void) | null = null;
      try {
        // A reload can interrupt the response after the server has already written the reply.
        // Even a stale read is safe: the retry uses the exact same idempotency keys.
        // An unprepared reply was saved before the first request could leave.
        if (again && saved.prepared && await replyLanded(shown.thread_id, key) === 'yes') {
          forget();
          drawing.went();
          void next.onChanged().then(drawing.read, drawing.read);
          return;
        }
        if (files && saved.waiting) {
          const arrived = await arriving!;
          if ('failed' in arrived) {
            active = false;
            return drawing.failure({ line: filesNotSent(arrived.failed), retry, dismiss });
          }
          requests.at(-1)!.input.uploads = arrived.uploads.map(f => f.upload_id);
          delete saved.waiting;
        }
        if (picks.length) {
          release = await next.saves.forSend();
          if (!release) throw new Error('An answer could not be saved.');
        }
        const last = requests.at(-1)!;
        if (!saved.prepared) {
          const skills = await inboxSkillsBlock([words], INBOX_REPLY_SKILL_AUDIENCE, undefined, next.skillFilter, shown.thread_id);
          if (skills) last.input.feedback = withSkillsBlock('', skills);
          saved.prepared = true;
          keepReply(saved);
        }
        while (sent < requests.length) {
          const request = requests[sent]!;
          const result = await next.post({ ...request, shown });
          sent++;
          if (request !== last) {
            saved.sent = sent;
            keepReply(saved);
            continue;
          }
          forget();
          uploadsWent(request.input.uploads ?? []);
          if (result.held) return drawing.held(result.held);
          const written = result.reply as InboxMessageWire | null;
          if (written) drawing.written(written.id);
          drawing.went();
          if (next.linked) {
            void (written && next.onSentThere ? next.onSentThere(written.id) : next.onChanged()).then(drawing.read, drawing.read);
            return;
          }
          if (!(result.thread_read && await next.onSentRead?.(result.thread_read))) await next.onChanged();
        }
        drawing.read();
      } catch (cause) {
        // A failed refresh or a lost answer after a successful write isn't a refusal.
        const refused = cause instanceof InboxApiError && cause.status >= 400 && cause.status < 500;
        if (sent === requests.length || (!refused && await replyLanded(shown.thread_id, preview.key) === 'yes')) {
          forget();
          uploadsWent(requests.at(-1)?.input.uploads ?? []);
          drawing.went();
          void next.onChanged().then(drawing.read, drawing.read);
          return;
        }
        active = false;
        drawing.failure({ line: sendFailure(cause).line, retry, dismiss });
      } finally {
        release?.();
      }
    });
  }
  if (!recovered) submit();
}

/** At most one consumption per render, including a second click before React
 * commits. Read the live text because key presses needn't rerender the pane. */
export function useNextEditor(host: Omit<NextReply, 'words' | 'files' | 'quote' | 'picks' | 'starts'> & {
  /** Null: one the words name can't be started now, so nothing is sent (`startsNamed`). */
  starts: readonly StartToSend[] | null;
  draft: ReturnType<typeof import('../coordinator/useNextChatDraft').useNextChatDraft>;
  files: ReturnType<typeof useComposeFiles>;
  carried: ReturnType<typeof import('./replyQueue').carriedBy>;
  answers: readonly { id: string }[];
  toEnd: () => void;
  /** Its press left the box with nothing in it: the host closes it, as after any Send (a chat's box stays). */
  emptied: () => void;
  sending: boolean;
  blocked: boolean;
  setError: (line: string) => void;
  hasSend: (key: string) => boolean;
  outbox: readonly { key: string }[];
}) {
  const { files, carried, draft, thread } = host;
  useLayoutEffect(() => {
    for (const saved of keptReplies(thread.thread_id)) {
      const { key } = saved.preview;
      if (host.hasSend(key)) continue;
      if (thread.messages.some(m => isPersonAuthor(m.author) && m.idempotency_key === key) ||
          host.outbox.some(entry => entry.key === key)) {
        forgetReply(thread.thread_id, key);
        continue;
      }
      const picks = new Map(saved.picks);
      deliver(host, saved, withPicks(thread, picks, new Set(picks.keys())), true);
    }
    // Read once per visit. The live thread read replaces recovered rows by request key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.thread_id]);
  if (!draft.field) return { keys: undefined, picks: new Set<string>(), send: undefined };
  // What a Send carries is its own until it ends, not until its message is drawn from the thread's read.
  const tiles = files.files.filter(f => !replyFileOut(thread.thread_id, f) && (!f.upload || !carried.files.has(f.upload.upload_id)));
  const keys = new Set(tiles.map(f => f.key));
  const going = new Set(tiles.filter(sendable).map(f => f.key));
  const picks = new Set(host.answers.map(a => a.id).filter(id => !carried.picks.has(id)));
  const ready = host.sending && draft.field && !host.blocked && (draft.typed || going.size || picks.size);
  let used = false;
  return { keys, picks, send: !ready ? undefined : () => {
    const words = draft.field!.get().trim();
    if (used || (!words && !going.size && !picks.size)) return;
    const { starts } = host;
    if (!starts) return host.setError(START_NOT_HERE);
    used = true;
    if (!sendNextReply({ ...host, starts, words, quote: draft.quote, files: sendFilesOf(files.take(going)), picks })) {
      used = false;
      files.letGo(going);
      host.setError('Could not save the next reply. Your draft is still here.');
      return;
    }
    files.forget(going);
    draft.clear();
    host.toEnd();
    if ([...keys].every(key => going.has(key))) host.emptied();
  } };
}
