import { useLayoutEffect } from 'react';
import { forgetReply, keepReply, keptReplies, pressOrder, type KeptReply } from './keptReplies';
import type { InboxMessageWire, InboxReplyQuote, InboxThread, InboxUpload } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { InboxApiError, type TagMode, type ThreadModel } from '../api';
import type { ReplyInput, useSendReply } from '../data/actions/send';
import type { useSendsDrawn } from '../data/actions/sendDraw';
import { replyLanded } from '../data/actions/sendLanded';
import type { PickQueue } from '../pickQueue';
import { uploadsWent } from '../replyDraft';
import { quoteToSend } from '../replyQuote';
import { latestBy } from '../replyRecipients';
import { sendFailure } from '../sendFailure';
import { sendTargetsOf, wordsMessage } from '../sendTargets';
import { INBOX_REPLY_SKILL_AUDIENCE, inboxSkillsBlock, withSkillsBlock } from '../skills';
import { sendTagsByTarget, type TagOption } from '../tags';
import { replyWordsWithMentions } from '../threadMentions';
import { newUuid } from '../uuid';
import { pendingReply } from './pendingReply';
import { queueReply, withPicks } from './replyQueue';

interface NextReply {
  subagent?: string;
  draftId?: string;
  thread: InboxThread;
  nameOf: (m: InboxMessageWire) => string;
  words: string;
  quote: InboxReplyQuote | null;
  uploads: readonly InboxUpload[];
  recipient?: { session: string; host?: string };
  picks: Set<string>;
  pending: ReadonlyMap<string, QuestionAnswer | null>;
  saves: PickQueue;
  tags: readonly string[];
  tagOptions: readonly TagOption[] | null;
  mode: TagMode;
  skillFilter: Parameters<typeof inboxSkillsBlock>[3];
  linked: boolean;
  draw: ReturnType<typeof useSendsDrawn>['drawSend'];
  post: ReturnType<typeof useSendReply>['mutateAsync'];
  onSentRead?: (read: ThreadModel) => Promise<boolean>;
  onChanged: () => Promise<void>;
}

/** This editor has no server draft to claim or clear. Capture the destination and
 * contents in the click, before the first reply resets the box. A retry uses
 * exactly the same requests and keys, even if the user has moved on. */
export function sendNextReply(next: NextReply) {
  const { words, uploads, recipient, picks } = next;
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
  const tags = sendTagsByTarget([{ id: preview.key, owner: recipient?.session ?? owner ?? null }], next.tags, new Map(), next.tagOptions, next.mode).get(preview.key);
  const expanded = replyWordsWithMentions(next.draftId ?? shown.thread_id, words);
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
      ...(last && uploads.length ? { uploads: uploads.map(f => f.upload_id) } : {}),
      ...(!next.subagent && last && tags?.length ? { tags } : {}),
      ...(next.subagent ? { subagent: next.subagent } : last && carries && to ? { to } : {}),
      ...(last && !next.linked ? { with_thread: true } : {}),
    };
    return { messageId: message.id, input };
  });

  const saved: KeptReply = {
    at: pressOrder(), preview: { key: preview.key, message: { ...preview.message, thread_id: next.draftId ?? shown.thread_id }, words, answers: preview.answers },
    writing: [...preview.writing], requests,
    picks: shown.messages.flatMap(m => (m.questions ?? []).map(q => [m.id + '/' + q.key, q.answer ?? null] as [string, QuestionAnswer | null])),
  };
  if (!keepReply(saved)) return false;
  deliver(next, saved, shown, false);
  return true;
}

type Delivery = Pick<NextReply, 'linked' | 'draw' | 'post' | 'onChanged' | 'onSentRead' | 'saves' | 'skillFilter'>;

function deliver(next: Delivery, saved: KeptReply, shown: InboxThread, recovered: boolean) {
  const { preview, requests, picks } = saved;
  const { words, key } = preview;
  const forget = () => forgetReply(preview.message.thread_id, key);
  const dismiss = () => { forget(); drawing.stopped(); };
  const retry = () => submit(true);
  const drawing = next.draw({
    ...preview, queued: true, leaving: true, writing: new Set(saved.writing),
    failed: recovered ? { line: saved.prepared ? 'Delivery not confirmed.' : 'Not sent.', retry, dismiss } : undefined,
  });
  let active = false;
  let sent = saved.sent ?? 0;
  function submit(again = false) {
    if (active) return;
    active = true;
    if (again) drawing.failure();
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
            void next.onChanged().then(drawing.read, drawing.read);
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
export function useNextEditor(host: Omit<NextReply, 'words' | 'uploads' | 'quote' | 'picks'> & {
  draft: ReturnType<typeof import('../coordinator/useNextChatDraft').useNextChatDraft>;
  files: import('@plannotator/ui/components/inbox-thread/reply').ReplyFilesHook;
  carried: ReturnType<typeof import('./replyQueue').carriedBy>;
  answers: readonly { id: string }[];
  toEnd: () => void;
  sending: boolean;
  blocked: boolean;
  setError: (line: string) => void;
  hasSend: (key: string) => boolean;
  outbox: readonly { key: string }[];
}) {
  const { files, carried, draft, thread } = host;
  useLayoutEffect(() => {
    for (const saved of keptReplies(host.draftId ?? thread.thread_id)) {
      const { key } = saved.preview;
      if (host.hasSend(key)) continue;
      if (thread.messages.some(m => m.author.kind === 'person' && m.idempotency_key === key) ||
          host.outbox.some(entry => entry.key === key)) {
        forgetReply(host.draftId ?? thread.thread_id, key);
        continue;
      }
      const picks = new Map(saved.picks);
      deliver(host, saved, withPicks(thread, picks, new Set(picks.keys())), true);
    }
    // Read once per visit. The live thread read replaces recovered rows by request key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread.thread_id, host.draftId]);
  if (!draft.field) return { keys: undefined, picks: new Set<string>(), send: undefined };
  const tiles = files.files.filter(f => !f.upload || !carried.files.has(f.upload.upload_id));
  const keys = new Set(tiles.map(f => f.key));
  const uploads = files.uploaded.filter(f => !carried.files.has(f.upload_id));
  const picks = new Set(host.answers.map(a => a.id).filter(id => !carried.picks.has(id)));
  const ready = host.sending && draft.field && !host.blocked && !files.uploading && (draft.typed || uploads.length || picks.size);
  let used = false;
  return { keys, picks, send: !ready ? undefined : () => {
    const words = draft.field!.get().trim();
    if (used || (!words && !uploads.length && !picks.size)) return;
    used = true;
    if (!sendNextReply({ ...host, words, quote: draft.quote, uploads, picks })) {
      used = false;
      host.setError('Could not save the next reply. Your draft is still here.');
      return;
    }
    files.forget(new Set(tiles.filter(f => f.upload).map(f => f.key)));
    draft.clear();
    host.toEnd();
  } };
}
