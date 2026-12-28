import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InboxLookItem, InboxLooksWire } from '@plannotator/core/inbox-looks';
import type { InboxThread, InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadSlotHost } from '../thread/slotHost';
import type { ReviewDraft } from './ReviewItem';
import { useDecisionQueue } from '../decisions/useDecisionQueue';
import { reviewGroups } from './reviewList';
import { reviewViews } from './reviewActions';
import { get } from '../api';
import { inboxUrl, rememberMachine } from '../inboxUrl';
import { isComposingKey, isEditableTarget, keyTarget } from '../shortcuts/guards';

const emptyRows = new Map<string, InboxListRow>();
const empty: InboxLookItem[] = [];
const blank = (): ReviewDraft => ({ words: '', marks: [] });
type Place = 'queue' | 'wall' | { key: string };
/** A field, an open menu or a layer over Review (a picture, a dialog) takes Escape first; Review's own question card does not. */
const ownsEscape = (from: Element | null) => isEditableTarget(from) || !!from?.closest('[aria-expanded="true"], [data-popup-open], [role="menu"], [role="listbox"]')
  || [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].some(layer => !layer.closest('.ib-review-window'));
const initial = () => ({ open: false, order: [] as string[], place: 'queue' as Place, drafts: new Map<string, ReviewDraft>() });

const noOpen = () => {};

export function useReview(coordinator: InboxCoordinator | null, chat: InboxThread, host?: ThreadSlotHost, parked = false) {
  const id = coordinator?.id;
  const [owner, setOwner] = useState(id);
  const [session, set] = useState(initial);
  if (owner !== id) { setOwner(id); set(initial()); }
  const live = !!id && owner === id && !parked;
  // Only its button opens Review. Leaving the chat closes it, so nothing brings it back but the button.
  if (parked && session.open) set({ ...session, open: false });
  const active = live && session.open;
  const rows = host?.review?.rows ?? emptyRows;
  const summary = host?.review?.summary;
  const queue = useDecisionQueue(live && (active || !summary), active, rows, noOpen, host?.review?.back);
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
  const groups = useMemo(() => reviewGroups(items), [items]);
  const count = questions + groups.waiting.length + groups.fresh.length;
  const shown = useMemo(() => {
    const positions = new Map(session.order.map((key, i) => [key, i]));
    const at = (item: InboxLookItem) => positions.get(item.key) ?? Infinity;
    return [...groups.waiting, ...groups.fresh, ...groups.seen].sort((a,b) => at(a) - at(b));
  }, [groups, session.order]);
  const { place } = session;
  const chosen = typeof place === 'object' ? items.find(i => i.key === place.key && i.state !== 'sent_back' && i.state !== 'good') : undefined;
  const deciding = !chosen && place !== 'wall' && (questions > 0 || (!queue.decisionQueue && !summary));
  const current = chosen ?? (place === 'wall' || deciding ? undefined : groups.waiting[0] ?? groups.fresh[0]);
  const strip = current && !shown.includes(current) ? groups.other.includes(current) ? groups.other : [current] : shown;
  // Hold the result being read, even when another question arrives or a replacement moves down the queue.
  const key = current?.key;
  useEffect(() => {
    if (active && key && !chosen) set(s => ({ ...s, place: { key }, order: shown.map(i => i.key) }));
  }, [active, key, chosen, place, shown]);
  // Escape (the map's "Close, one layer at a time") and the browser's Back leave it, from wherever in it the person is.
  const stepping = useRef(false);
  useEffect(() => {
    if (!active) return;
    const close = () => set(s => ({ ...s, open: false }));
    const popped = () => (stepping.current ? (stepping.current = false) : close());
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || isComposingKey(event) || ownsEscape(keyTarget(event))) return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', popped);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('popstate', popped);
    };
  }, [active]);
  const change = (id: string, patch: Partial<ReviewDraft>) => set(s => ({
    ...s, drafts: new Map(s.drafts).set(id, { ...(s.drafts.get(id) ?? blank()), ...patch }),
  }));
  const show = (open: boolean, place?: Place) => {
    set(s => ({ ...s, open, place: place ?? s.place, order: open && !s.open ? shown.map(i => i.key) : s.order }));
    if (open && !active) void result.refetch();
  };
  const select = (item: InboxLookItem) => show(true, { key: item.key });
  const pictures = useMemo(() => {
    if (!live) return null;
    const matches = new Map<string, { item: InboxLookItem; index: number }>();
    const captions = new Map<string, string>();
    for (const item of items) {
      if (item.state === 'sent_back' || item.state === 'good') continue;
      reviewViews(item).forEach((view, index) => {
        const hit = { item, index };
        matches.set(view.attachment_id, hit);
        if (!matches.has(view.sent_sha256)) matches.set(view.sent_sha256, hit);
      });
    }
    for (const message of chat.messages) {
      for (const file of [...(message.inline_images ?? []), ...(message.attachments ?? [])]) {
        const hit = matches.get(file.id) ?? matches.get(file.sent_sha256);
        if (!hit) continue;
        matches.set(file.id, hit);
        captions.set(file.id, hit.item.state === 'waiting' ? 'Redone with your words' : hit.item.state === 'picked' ? 'As you picked' : 'Finished');
      }
    }
    return { matches, captions };
  }, [items, chat.messages, live]);
  return {
    /** Back to Review from a tab its source opened: the chat's own Back that comes with it is not the person's. */
    returnAfterBack: () => { stepping.current = true; show(true); },
    enabled: !!id, active, count, questions, deciding, cards, queue, groups, strip, current, result, show, select, captions: pictures?.captions ?? null,
    draft: current && session.drafts.get(current.id) || blank(), change,
    complete: (item: InboxLookItem) => set(s => {
      const drafts = new Map(s.drafts);
      drafts.delete(item.id);
      if (s.place === 'wall' || (typeof s.place === 'object' && s.place.key !== item.key)) return { ...s, drafts };
      return { ...s, drafts, place: 'queue' };
    }),
  };
}
export type Review = ReturnType<typeof useReview>;
