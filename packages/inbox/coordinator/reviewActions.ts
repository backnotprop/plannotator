import { held } from './reviewList';
import { newUuid } from '@plannotator/ui/utils/uuid';
import type { InboxLookItem } from '@plannotator/core/inbox-looks';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { inboxApi, post } from '../api';
import { inboxUrl, messageUrl } from '../inboxUrl';
import { attachmentFeedback, imageCommentAnnotation } from '../attachments';
import { shortTime } from '../format';
import { pullStateWord } from '../threadPulls/model';
import type { ReviewDraft, ReviewLook } from './ReviewItem';

function releaseWords(release: string | undefined, running: string | undefined) {
  if (!release) return 'Release unknown';
  if (release === 'next') return 'In the next release';
  const stable = /^v?\d+\.\d+\.\d+$/;
  if (!stable.test(release)) return 'Release unknown';
  if (!running || !stable.test(running)) return `Released in ${release}`;
  const current = running.replace(/^v/, '');
  const included = current.localeCompare(release.replace(/^v/, ''), 'en', { numeric: true }) >= 0;
  return `${release} · ${included ? 'Included in' : 'Missing from'} your v${current}`;
}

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
  const ships = held(item);
  const status = ships ? 'Ships when you say so.'
    : release ? releaseWords(release, undefined) : pull ? pullStateWord(pull.state) : item.state === 'picked' ? 'As you picked' : item.state === 'waiting' ? '' : 'Finished';
  return {
    id: item.id, title: item.title, words: item.asked?.text ?? '', time: item.asked && shortTime(item.asked.at) || undefined,
    summary: item.line ?? '', status, why: item.list?.why, agent: item.agent.name ?? undefined,
    waiting: item.state === 'waiting', ships, pictures,
    start: Math.max(0, pictures.findIndex(p => p.file.id === first?.attachment_id)),
  };
}

export const markSeen = (id: string, seen = true) => post(messageUrl(id, '/look-seen'), { seen });

export async function markAllSeen(items: InboxLookItem[]) {
  const groups = new Map<string | undefined, string[]>();
  for (const item of items) {
    if (item.seen_at !== null || held(item)) continue;
    const ids = groups.get(item.machine) ?? [];
    ids.push(item.id);
    groups.set(item.machine, ids);
  }
  const results = await Promise.allSettled([...groups].map(([machine, seen]) =>
    post<{ done: string[]; skipped: string[] }>(inboxUrl('/looks', undefined, machine), { seen })));
  return results.flatMap(result => result.status === 'fulfilled' ? result.value.done : []);
}

export const markGood = (id: string, good: boolean) => post(messageUrl(id, '/look'), { good });


/** Keep Send retries idempotent even if the acknowledgement was lost. */
export function feedbackSender() {
  const keys = new WeakMap<ReviewDraft, string>();
  return async (item: InboxLookItem, draft: ReviewDraft, files: InboxAttachmentState[]) => {
    const key = keys.get(draft) ?? newUuid();
    keys.set(draft, key);
    const { point } = draft;
    const words = draft.words.trim();
    const picture = point && words && files.find(f => f.id === point.file);
    if (point && words && !picture) throw new Error('The picture you commented on is unavailable.');
    const marks = picture && point ? [...draft.marks, { file: picture.id, annotation: imageCommentAnnotation({
      id: key, name: picture.name, text: words + ' (at ' + Math.round(point.x * 100) + '% across, ' + Math.round(point.y * 100) + '% down)',
    }) }] : draft.marks;
    const records = await Promise.all(marks.map(async mark => {
      const file = files.find(f => f.id === mark.file);
      if (!file) throw new Error('The marked picture is unavailable.');
      return (await inboxApi.saveAnnotation(file.id, file.sent_sha256, mark.annotation)).annotation;
    }));
    return inboxApi.reply(item.id, {
      idempotency_key: key, words: picture ? '' : words, questions: [],
      ...(records.length ? { feedback: attachmentFeedback(records, files, new Map(), ''), annotation_ids: records.map(r => r.id) } : {}),
    });
  };
}
