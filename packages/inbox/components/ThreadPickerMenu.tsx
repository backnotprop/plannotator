/**
 * The `[[` thread picker's list (issue #4102), drawn in FloatingSkillMenu's box as the `@` and `#` lists are, and
 * placed above or below it by the skill list's own rule (`computeMenuPlacement`). A listbox whose groups are
 * `role="group"`s labelled by their headings (this project, other projects, archived; headings only when more than
 * one group shows), option ids `<id>-option-<flat index>` for the field's `aria-activedescendant`.
 *
 * A row: the mark the thread list draws for the thread (`PickMark`), its title, where it is (the project when it is
 * not the reply's, the machine when it is a linked one's, "Archived"), and how long ago it last moved, quiet. On a
 * list narrower than 20rem (a container query on the list) the time goes first, before the title is cut.
 */
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { computeMenuPlacement } from '@plannotator/ui/components/SkillReferenceMenu';
import { HueDot, LetterMark, showsThreads, useRowMarks } from '../letterMarks';
import { useListLook } from '../listLook';
import { linkedMachineFacts } from '../inboxUrl';
import { relativeTime } from '../relativeTime';
import type { ThreadPick, ThreadPickGroup } from '../threadPicker';
import type { ThreadPickerMenuState } from '../useThreadPicker';
import { RowAgents, rowScriptOf } from './RowAgents';
import { RowAvatar } from './rowMarks';
import { rowAgent, titleOf } from './rowParts';

export const THREAD_PICK_GROUP_HEADINGS: Record<ThreadPickGroup, string> = {
  here: 'This project',
  elsewhere: 'Other projects',
  archived: 'Archived',
};

/** Upper bound on the list's height, as the skill list's. */
const MAX_LIST_HEIGHT = 256;

/** Where a pick is, in the row's quiet words: what the title alone does not say. */
export function threadPickWhere(pick: ThreadPick, replyProjectId: string | null): string {
  const parts: string[] = [];
  if (pick.thread.project && pick.thread.projectId !== replyProjectId) parts.push(pick.thread.project);
  if (pick.thread.machine) parts.push(linkedMachineFacts(pick.thread.machine)?.name ?? 'Another computer');
  if (pick.thread.archived) parts.push('Archived');
  return parts.join(' · ');
}

/**
 * The mark the list draws for the thread, one per row: a letter mark when Settings → Rows has them on (the avatar,
 * else the thread's inline tile or its hue dot), else the agents' tiles, none with agent icons hidden.
 */
function PickMark({ row }: { row: InboxListRow }) {
  const { marks } = useRowMarks();
  const [look] = useListLook();
  if (marks.style === 'avatar' && marks.what !== 'off') return <RowAvatar row={row} size={24} />;
  if (marks.style === 'inline' && showsThreads(marks.what)) return <LetterMark name={titleOf(row)} seed={row.thread_id} size={20} />;
  if (marks.style === 'dot' && showsThreads(marks.what)) return <HueDot seed={row.thread_id} />;
  if (look.hideAgents) return null;
  const agent = rowAgent(row);
  return <RowAgents participants={row.participants} agent={agent} lastAgent={row.last_agent} script={rowScriptOf(row, agent, row.project?.name ?? '')} />;
}

export function ThreadPickerMenu({
  id,
  menu,
  onSelect,
  boundary,
  prefer = 'above',
  maxListHeight,
}: {
  id: string;
  menu: ThreadPickerMenuState;
  onSelect: (index: number) => void;
  boundary?: () => { top: number; bottom: number } | null;
  prefer?: 'above' | 'below';
  maxListHeight?: number;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState({ direction: prefer, maxListHeight: maxListHeight ?? MAX_LIST_HEIGHT });
  const optionsRef = useRef({ boundary, prefer, maxListHeight });
  optionsRef.current = { boundary, prefer, maxListHeight };
  const measure = useCallback(() => {
    const menuEl = menuRef.current;
    const listEl = listRef.current;
    const anchor = menuEl?.parentElement;
    if (!menuEl || !listEl || !anchor) return;
    const chrome = Math.max(0, menuEl.offsetHeight - listEl.offsetHeight);
    const box = optionsRef.current.boundary?.() ?? null;
    const next = computeMenuPlacement(anchor.getBoundingClientRect(), listEl.scrollHeight, chrome, box ? box.bottom : window.innerHeight, {
      boundaryTop: box ? box.top : 0,
      prefer: optionsRef.current.prefer,
      maxListHeight: optionsRef.current.maxListHeight ?? MAX_LIST_HEIGHT,
    });
    setPlacement((prev) => (prev.direction === next.direction && prev.maxListHeight === next.maxListHeight ? prev : next));
  }, []);
  useLayoutEffect(() => measure());
  useEffect(() => {
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [measure]);
  useEffect(() => {
    if (menu.activeIndex === null) return;
    listRef.current?.querySelector<HTMLElement>(`[id="${id}-option-${menu.activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [id, menu.activeIndex]);

  const now = Date.now();
  const groups: { group: ThreadPickGroup; items: { pick: ThreadPick; index: number }[] }[] = [];
  menu.picks.forEach((pick, index) => {
    const last = groups[groups.length - 1];
    if (last?.group === pick.group) last.items.push({ pick, index });
    else groups.push({ group: pick.group, items: [{ pick, index }] });
  });
  const headed = groups.length > 1;

  return (
    <div
      ref={menuRef}
      id={id}
      role="listbox"
      aria-label="Threads"
      data-skill-menu="true"
      data-thread-picker=""
      data-skill-menu-placement={placement.direction}
      data-popover-layer="true"
      className={`absolute left-0 right-0 z-[110] bg-popover border border-border rounded-xl shadow-2xl overflow-hidden ${
        placement.direction === 'above' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
      }`}
    >
      <div ref={listRef} data-skill-menu-list="true" className="@container overflow-y-auto p-1.5 flex flex-col gap-px" style={{ maxHeight: placement.maxListHeight }}>
        {groups.map(({ group, items }) => {
          const headingId = `${id}-group-${group}`;
          return (
            <Fragment key={group}>
              <div role="group" aria-labelledby={headed ? headingId : undefined} aria-label={headed ? undefined : THREAD_PICK_GROUP_HEADINGS[group]} data-thread-pick-group={group} className="flex flex-col gap-px">
                {headed && (
                  <div id={headingId} role="presentation" data-thread-pick-heading="" className="px-2.5 pt-1.5 pb-0.5 text-[11px] font-medium text-muted-foreground">
                    {THREAD_PICK_GROUP_HEADINGS[group]}
                  </div>
                )}
                {items.map(({ pick, index }) => {
                  const row = menu.rows.get(pick.thread.id);
                  const where = threadPickWhere(pick, menu.replyProjectId);
                  return (
                    <button
                      key={pick.thread.id}
                      type="button"
                      id={`${id}-option-${index}`}
                      role="option"
                      aria-selected={index === menu.activeIndex}
                      tabIndex={-1}
                      data-skill-item={pick.thread.id}
                      data-thread-pick={pick.thread.id}
                      data-skill-item-active={index === menu.activeIndex ? 'true' : undefined}
                      // Picked on mousedown, as the `@` list picks (TagPicker): before the field could lose focus, and
                      // on a touch screen only after a tap (a browser sends no mousedown for a swipe), so scrolling the
                      // list never picks the row the finger landed on.
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onSelect(index);
                      }}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-[13px] leading-snug transition-colors ${
                        index === menu.activeIndex ? 'bg-muted' : 'hover:bg-muted/50'
                      }`}
                    >
                      <span className="shrink-0" aria-hidden="true">
                        {row && <PickMark row={row} />}
                      </span>
                      <span data-thread-pick-part="title" className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {pick.thread.title}
                      </span>
                      {where && (
                        <span data-thread-pick-part="where" className="min-w-0 max-w-[40%] shrink truncate text-xs text-muted-foreground">
                          {where}
                        </span>
                      )}
                      {/* The first to go on a narrow list (under 20rem), before the title is cut. */}
                      <span data-thread-pick-part="time" className="hidden @[20rem]:inline shrink-0 text-xs text-muted-foreground/80">
                        {relativeTime(pick.thread.at, now)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
