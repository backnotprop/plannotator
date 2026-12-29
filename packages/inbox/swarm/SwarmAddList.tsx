import { useEffect } from 'react';
import { INBOX_CONDUCTOR_HOST } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';
import type { TaggableModel } from '../api';
import { whenTime } from '../format';
import { tagOptions, type TagOption } from '../tags';
import { useMenuSpot, useTaggable } from '../components/TagPicker';
import { overlapBox, skillListRoom, visibleBox } from '../caretMenu';
import { swarmEscapeIsOurs } from './escape';

/** The thread's scroll box under its header: the list takes the side it fits on, never past it (TagPicker's useMenuSpot). */
const addListRoom = (menu: HTMLElement) => {
  const body = menu.closest('.ib-pbody');
  return body ? overlapBox(skillListRoom(menu), visibleBox(body, null)) : skillListRoom(menu);
};

/** An agent in Conductor's cloud can't join a swarm: one here is not woken, one on a linked computer is left out. */
export const swarmModel = (model: TaggableModel): TaggableModel => ({
  ...model,
  sessions: model.sessions.flatMap((s) => (s.host !== INBOX_CONDUCTOR_HOST ? [s] : 'machine' in s ? [] : [{ ...s, kind: 'mcp' as const }])),
});

/**
 * The status view's Add an agent list: every agent the thread can reach (the reply's `@` list, `threads/:id/taggable`:
 * this computer's and each linked computer's), less the swarm's members. Drawn as the reply's "to" list is (the `@`
 * list's box and rows, ReplyRecipient.tsx), above the foot or below it (`addListRoom`). A press on a row adds that agent (`swarmApi.add`), Escape or
 * a press outside closes it.
 */
export function SwarmAddList({ threadId, members, onPick, onClose }: { threadId: string; members: ReadonlySet<string>; onPick: (option: TagOption) => void; onClose: () => void }) {
  const { ref: box, style } = useMenuSpot(null, addListRoom);
  const model = useTaggable(threadId, true);
  const options = tagOptions(model && swarmModel(model), null, null, whenTime).filter((o) => !members.has(o.id) && o.taggable);

  useEffect(() => {
    const press = (event: PointerEvent) => {
      const anchor = box.current?.parentElement;
      if (anchor && !anchor.contains(event.target as Node)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !swarmEscapeIsOurs(event, box.current)) return;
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

  return (
    <div ref={box} className="ib-tg-menu ib-swarm-addlist" role="group" aria-label="Add an agent" data-swarm-add-list="" style={style}>
      {model && options.length === 0 && <p className="ib-swarm-addnone">No other agent is running.</p>}
      {options.map((o) => (
        <div key={o.id} className="ib-rpick-row" data-swarm-add-row={o.id}>
          <button type="button" className="ib-rpick-name" onClick={() => onPick(o)}>
            <HostMark host={o.host} agent={o.id} />
            <span className="ib-rpick-ol">
              <span className="ib-rpick-l" dir="auto">
                {o.label}
              </span>
              <span className="ib-rpick-d" dir="auto">
                {o.detail}
              </span>
            </span>
          </button>
        </div>
      ))}
    </div>
  );
}
