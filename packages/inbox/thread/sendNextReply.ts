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
  const drawing = next.draw({ ...preview, queued: true, leaving: true });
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
  const expanded = replyWordsWithMentions(shown.thread_id, words);
  const requests = parts.map(({ message, questions }, index) => {
    const last = index === parts.length - 1;
    const input: ReplyInput = {
      idempotency_key: last ? preview.key : newUuid(), questions,
      words: last ? expanded : '',
      ...(last && quote ? { quote } : {}),
      ...(last && uploads.length ? { uploads: uploads.map(f => f.upload_id) } : {}),
      ...(last && tags?.length ? { tags } : {}),
      ...(last && carries && to ? { to } : {}),
      ...(last && !next.linked ? { with_thread: true } : {}),
    };
    return { messageId: message.id, input, shown };
  });

  let active = false;
  let sent = 0;
  let prepared = false;
  function submit(retry = false) {
    if (active) return;
    active = true;
    if (retry) drawing.failure();
    void queueReply(shown.thread_id, async () => {
      let release: (() => void) | null = null;
      try {
        if (picks.size) {
          release = await next.saves.forSend();
          if (!release) throw new Error('An answer could not be saved.');
        }
        const last = requests.at(-1)!;
        if (!prepared) {
          const skills = await inboxSkillsBlock([words], INBOX_REPLY_SKILL_AUDIENCE, undefined, next.skillFilter, shown.thread_id);
          if (skills) last.input.feedback = withSkillsBlock('', skills);
          prepared = true;
        }
        while (sent < requests.length) {
          const request = requests[sent]!;
          const result = await next.post(request);
          sent++;
          if (request !== last) continue;
          uploadsWent(request.input.uploads ?? []);
          if (result.held) return drawing.held(result.held);
          const written = result.reply as InboxMessageWire | null;
          if (written) drawing.written(written.id);
          drawing.went();
          if (!(result.thread_read && await next.onSentRead?.(result.thread_read))) await next.onChanged();
        }
        drawing.read();
      } catch (cause) {
        // A failed refresh or a lost answer after a successful write isn't a refusal.
        const refused = cause instanceof InboxApiError && cause.status >= 400 && cause.status < 500;
        if (sent === requests.length || (!refused && await replyLanded(shown.thread_id, preview.key) === 'yes')) {
          uploadsWent(uploads.map(f => f.upload_id));
          drawing.went();
          void next.onChanged().then(drawing.read, drawing.read);
          return;
        }
        active = false;
        drawing.failure({ line: sendFailure(cause).line, retry: () => submit(true), dismiss: drawing.stopped });
      } finally {
        release?.();
      }
    });
  }
  submit();
}

/** At most one consumption per render, including a second click before React
 * commits. Read the live text because key presses needn't rerender the pane. */
export function nextEditor(host: Omit<NextReply, 'words' | 'uploads' | 'quote' | 'picks'> & {
  draft: ReturnType<typeof import('../coordinator/useNextChatDraft').useNextChatDraft>;
  files: import('@plannotator/ui/components/inbox-thread/reply').ReplyFilesHook;
  carried: ReturnType<typeof import('./replyQueue').carriedBy>;
  answers: readonly { id: string }[];
  toEnd: () => void;
  sending: boolean;
  blocked: boolean;
}) {
  const { files, carried, draft } = host;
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
    sendNextReply({ ...host, words, quote: draft.quote, uploads, picks });
    files.forget(new Set(tiles.filter(f => f.upload).map(f => f.key)));
    draft.clear();
    host.toEnd();
  } };
}
