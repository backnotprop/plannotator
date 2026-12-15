import { newUuid } from '@plannotator/ui/utils/uuid';
import type { InboxLookItem } from '@plannotator/core/inbox-looks';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { inboxApi, post } from '../api';
import { inboxUrl, messageUrl } from '../inboxUrl';
import { attachmentFeedback } from '../attachments';
import { releaseWords } from './GoalRelease';
import { shortTime } from '../format';
import { pullStateWord } from '../threadPulls/model';
import type { ReviewDraft, ReviewLook } from './ReviewItem';

export function reviewViews(item: InboxLookItem) {
  const previous = item.earlier[0];
  const before = previous?.views.find(v => v.side === 'after') ?? previous?.views[0];
  const after = item.views.find(v => v.side === 'after') ?? item.views.find(v => v.side !== 'before') ?? item.views[0];
  if (!before || !after || before.sent_sha256 === after.sent_sha256) return item.views;
  const old = item.views.find(v => v.sent_sha256 === before.sent_sha256) ?? before;
  return [{ ...old, label: previous.said || item.asked?.sent_back ? 'What you sent back' : 'Previous version' },
    after, ...item.views.filter(v => v !== old && v !== after)];
}

export function present(item: InboxLookItem, files: InboxAttachmentState[], release?: string): ReviewLook {
  const views = reviewViews(item);
  const first = item.views.find(v => v.side === 'after') ?? item.views.find(v => v.side !== 'before') ?? item.views[0];
  const pictures = views.flatMap(v => {
    const file = files.find(f => f.id === v.attachment_id);
    return file ? [{ file, label: v.label || file.name }] : [];
  });
  const pull = item.pulls[0];
  const status = item.ships ? 'Ships when you say so.'
    : release ? releaseWords(release, undefined) : pull ? pullStateWord(pull.state) : item.state === 'picked' ? 'As you picked' : item.state === 'waiting' ? '' : 'Finished';
  return {
    id: item.id, title: item.title, words: item.asked?.text ?? '', time: item.asked && shortTime(item.asked.at) || undefined,
    summary: item.line ?? '', status: [item.state === 'waiting' && (item.asked?.text ? 'Redone with your words.' : 'Redone.'), status].filter(Boolean).join(' '),
    waiting: item.state === 'waiting', ships: item.ships, pictures,
    start: Math.max(0, pictures.findIndex(p => p.file.id === first?.attachment_id)),
  };
}

export const markGood = (id: string, good: boolean) => post(messageUrl(id, '/look'), { good });

export async function approveFinished(items: readonly InboxLookItem[]) {
  const byMachine = new Map<string | undefined, string[]>();
  for (const item of items) {
    if (item.ships || item.state !== 'finished') continue;
    const ids = byMachine.get(item.machine) ?? [];
    ids.push(item.id);
    byMachine.set(item.machine, ids);
  }
  const results = await Promise.allSettled([...byMachine].map(([machine, good]) =>
    post<{ skipped: string[] }>(inboxUrl('/looks', undefined, machine), { good })));
  if (results.some(r => r.status === 'rejected' || r.value.skipped?.length)) throw new Error('Some items changed or could not be saved. Check the remaining ones.');
}

/** Keep Send retries idempotent even if the acknowledgement was lost. */
export function feedbackSender() {
  const keys = new WeakMap<ReviewDraft, string>();
  return async (item: InboxLookItem, draft: ReviewDraft, files: InboxAttachmentState[]) => {
    const key = keys.get(draft) ?? newUuid();
    keys.set(draft, key);
    const records = await Promise.all(draft.marks.map(async mark => {
      const file = files.find(f => f.id === mark.file);
      if (!file) throw new Error('The marked picture is unavailable.');
      return (await inboxApi.saveAnnotation(file.id, file.sent_sha256, mark.annotation)).annotation;
    }));
    return inboxApi.reply(item.id, {
      idempotency_key: key, words: draft.words.trim(), questions: [],
      ...(records.length ? { feedback: attachmentFeedback(records, files, new Map(), ''), annotation_ids: records.map(r => r.id) } : {}),
    });
  };
}
