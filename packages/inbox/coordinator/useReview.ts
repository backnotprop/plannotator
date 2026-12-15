import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InboxLookItem, InboxLooksWire } from '@plannotator/core/inbox-looks';
import type { InboxThread, InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ReviewDraft } from './ReviewItem';
import { useDecisionQueue } from '../decisions/useDecisionQueue';
import { reviewViews } from './reviewActions';
import { get } from '../api';
import { inboxUrl, rememberMachine } from '../inboxUrl';

export const reviewEnabled = () => {
  try { return localStorage.getItem('plannotator-coordinator-review') === '1'; }
  catch { return false; }
};

const emptyRows = new Map<string, InboxListRow>();
const empty: InboxLookItem[] = [];
const blank = (): ReviewDraft => ({ words: '', marks: [] });
type Place = 'queue' | 'wall' | { key: string };
const initial = () => ({ open: false, place: 'queue' as Place, later: [] as string[], drafts: new Map<string, ReviewDraft>() });

export function useReview(coordinator: InboxCoordinator | null, chat: InboxThread, host?: ThreadSlotHost, parked = false) {
  const [enabled] = useState(reviewEnabled);
  const id = enabled ? coordinator?.id : undefined;
  const [owner, setOwner] = useState(id);
  const [session, set] = useState(initial);
  if (owner !== id) { setOwner(id); set(initial()); }
  const live = !!id && owner === id && !parked;
  const active = live && session.open;
  const rows = host?.review?.rows ?? emptyRows;
  const summary = host?.review?.summary;
  const queue = useDecisionQueue(live && (active || !summary), active, rows, () => {});
  const members = useMemo(() => new Set(!live ? [] : [chat.thread_id, ...(coordinator?.managed ?? []).filter(t => !t.released_at).map(t => t.thread_id)]), [coordinator, chat.thread_id, live]);
  const index = queue.decisionQueue?.items ?? summary;
  const questions = useMemo(() => live ? index?.filter(q => members.has(q.thread.id)).length ?? 0 : 0, [live, index, members]);
  const cards = useMemo(() => queue.cards?.filter(d => members.has(d.thread.id)) ?? null, [queue.cards, members]);
  const result = useQuery({
    queryKey: ['coordinator-looks', id],
    enabled: live,
    refetchInterval: active ? 10000 : 30000,
    queryFn: async ({ signal }) => {
      const wire = await get<InboxLooksWire>(inboxUrl('/looks', 'machines=1&coordinator=' + encodeURIComponent(id!)), signal);
      for (const item of wire.items) {
        rememberMachine([item.id, item.thread.id, ...item.views.map(v => v.attachment_id),
          ...item.earlier.flatMap(e => e.views.map(v => v.attachment_id))], item.machine);
      }
      return wire;
    },
  });
  const items = result.data?.items ?? empty;
  const groups = useMemo(() => {
    const later = new Map(session.later.map((key, i) => [key, i]));
    const waiting = items.filter(i => i.state === 'waiting');
    return {
      waiting: waiting.sort((a, b) => (later.get(a.key) ?? -1) - (later.get(b.key) ?? -1)),
      finished: items.filter(i => i.state === 'finished'),
      picked: items.filter(i => i.state === 'picked'),
    };
  }, [items, session.later]);
  const count = questions + groups.waiting.length;
  const { place } = session;
  const chosen = typeof place === 'object' ? items.find(i => i.key === place.key && i.state !== 'sent_back' && i.state !== 'good') : undefined;
  const deciding = !chosen && place !== 'wall' && (questions > 0 || (!queue.decisionQueue && !summary));
  const current = chosen ?? (place === 'wall' || deciding ? undefined : groups.waiting[0]);
  // Hold the result being read, even when another question arrives or a replacement moves down the queue.
  const key = current?.key;
  useEffect(() => {
    if (active && key && !chosen) set(s => ({ ...s, place: { key } }));
  }, [active, key, chosen, place]);
  const change = (id: string, patch: Partial<ReviewDraft>) => set(s => ({
    ...s, drafts: new Map(s.drafts).set(id, { ...(s.drafts.get(id) ?? blank()), ...patch }),
  }));
  const show = (open: boolean, place?: Place) => {
    set(s => ({ ...s, open, place: place ?? s.place }));
    if (open && !active) void result.refetch();
  };
  const select = (item: InboxLookItem) => show(true, { key: item.key });
  const picture = (file: string) => {
    if (!id) return false;
    const image = chat.messages.flatMap(m => [...(m.inline_images ?? []), ...(m.attachments ?? [])]).find(f => f.id === file);
    for (const item of items) {
      if (item.state === 'sent_back' || item.state === 'good') continue;
      const index = reviewViews(item).findIndex(v => v.attachment_id === file ||
        (image?.sent_sha256 && v.sent_sha256 === image.sent_sha256));
      if (index < 0) continue;
      change(item.id, { picture: index });
      select(item);
      return true;
    }
    return false;
  };
  return {
    enabled: !!id, active, count, questions, deciding, cards, queue, groups, current, result, show, select, picture,
    draft: current && session.drafts.get(current.id) || blank(), change,
    restart: async () => {
      await result.refetch();
      set(s => ({ ...s, place: 'queue' }));
    },
    later: (key: string) => set(s => ({ ...s, place: 'queue', later: [...s.later.filter(k => k !== key), key] })),
    complete: (item: InboxLookItem) => set(s => {
      const drafts = new Map(s.drafts);
      drafts.delete(item.id);
      if (s.place === 'wall' || (typeof s.place === 'object' && s.place.key !== item.key)) return { ...s, drafts };
      return { ...s, drafts, place: item.state === 'waiting' ? 'queue' : 'wall' };
    }),
  };
}
export type Review = ReturnType<typeof useReview>;
