import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as KeyboardEventOf } from 'react';
import { nextMentionRow } from '@plannotator/ui/hooks/useMentionAutocomplete';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { INBOX_CONDUCTOR_HOST } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { useInboxAgentsWho } from '../agentsList';
import { useAgentNames } from '../agents/agentNames';
import { atList } from '../atList';
import { namedTagOptions, type ThreadNames } from '../thread/useThreadSessions';
import type { TaggableModel } from '../api';
import { whenTime } from '../format';
import { tagOptions, type TagOption } from '../tags';
import { TagPicker, useTaggable } from '../components/TagPicker';
import { overlapBox, skillListRoom, visibleBox } from '../caretMenu';
import { swarmEscapeIsOurs } from './escape';

/** The list's tallest and its gaps: with this much room under the foot it opens there, off the members. */
const LIST_ROOM = 312;
/** The thread's scroll box under its header: the list takes the side it fits on, never past it (TagPicker's useMenuSpot). */
const addListRoom = (menu: HTMLElement) => {
  const body = menu.closest('.ib-pbody');
  const room = body ? overlapBox(skillListRoom(menu), visibleBox(body, null)) : skillListRoom(menu);
  const foot = menu.parentElement?.getBoundingClientRect();
  return room && foot && room.bottom - foot.bottom >= LIST_ROOM ? { ...room, top: foot.top } : room;
};

/** An agent in Conductor's cloud can't join a swarm: one here is not woken, one on a linked computer is left out. */
export const swarmModel = (model: TaggableModel): TaggableModel => ({
  ...model,
  sessions: model.sessions.flatMap((s) => (s.host !== INBOX_CONDUCTOR_HOST ? [s] : 'machine' in s ? [] : [{ ...s, kind: 'mcp' as const }])),
});

/**
 * The status view's Add an agent list: the reply's `@` list (TagPicker, ordered and filtered by atList.ts) with a search
 * field over it, for every agent the thread can reach less the swarm's members, and the new ones it can start. It opens
 * above the foot or below it (`addListRoom`). A pick adds that agent; Escape or a press outside closes the list.
 */
export function SwarmAddList({ threadId, names: inThread, members, news = [], onPick, onClose }: { threadId: string; names?: ThreadNames; members: ReadonlySet<string>; /** The new agents it can start in the thread (thread/newAgents.ts). */ news?: readonly TagOption[]; onPick: (option: TagOption) => void; onClose: () => void }) {
  const id = `ib-swarm-add-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const field = useRef<HTMLInputElement>(null);
  const model = useTaggable(threadId, true);
  const names = useAgentNames();
  const agents = useInboxAgentsWho(true);
  const [query, setQuery] = useState('');
  const [arrowed, setArrowed] = useState<number | null>(null);
  const options = useMemo(() => [...namedTagOptions(tagOptions(model && swarmModel(model), null, null, whenTime), names, agents, inThread).filter((o) => o.taggable), ...news], [model, names, agents, inThread, news]);
  const items = useMemo(() => atList(options, query, members), [options, query, members]);
  const active = items.length === 0 ? null : arrowed !== null ? Math.min(arrowed, items.length - 1) : query.trim() ? 0 : null;

  useEffect(() => {
    if (window.matchMedia?.('(hover: hover)').matches) field.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const anchor = field.current?.closest('.ib-swarm-addwrap');
      if (anchor && !anchor.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !swarmEscapeIsOurs(event, field.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('pointerdown', press, true);
    window.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', press, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [onClose]);

  const onKeyDown = (event: KeyboardEventOf<HTMLInputElement>) => {
    if (items.length === 0 || isImeCompositionKey(event.nativeEvent)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setArrowed(nextMentionRow(items, active, event.key === 'ArrowDown'));
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.shiftKey && active !== null && items[active]!.inline) {
      event.preventDefault();
      const next = active + (event.key === 'ArrowRight' ? 1 : -1);
      if (items[next]?.inline) setArrowed(next);
    } else if (event.key === 'Enter' && active !== null) {
      event.preventDefault();
      onPick(items[active]!);
    }
  };

  return (
    <TagPicker
      id={id}
      className="ib-swarm-addlist"
      label="Add an agent"
      menu={{ items, activeIndex: active, query, emptyNotice: !model ? 'Reading…' : query.trim() ? null : 'No other agent is running.' }}
      options={options}
      onSelect={(index) => onPick(items[index]!)}
      boundary={addListRoom}
      head={
        <div className="ib-cp-filter">
          <Icon name="search" size={14} />
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={id}
            aria-activedescendant={active !== null ? `${id}-option-${active}` : undefined}
            aria-label="Find an agent"
            placeholder="Find an agent"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setArrowed(null);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
      }
    />
  );
}
