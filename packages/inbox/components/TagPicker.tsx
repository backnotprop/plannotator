/**
 * The `@` picker and the notes under a composer that tags agents (approval
 * "inbox-tag-agents", Lines variant). The picker is a listbox of the live
 * sessions grouped by agent (the owner first, "Owns this thread"), then the
 * agents that read the Inbox only ("Reads the Inbox, not woken"). It follows
 * the skill picker's rules, driven by ui's `useMentionAutocomplete`: nothing
 * is active until arrowed onto, so Enter, Tab and Mod+Enter keep their
 * meaning; Escape closes it before the reply box. `@` is a composer trigger,
 * never a shortcut.
 *
 * TagNotes: "Goes to" with a chip per recipient, and one heads-up per tag
 * that does not own the thread (a different one for an agent that can't be
 * woken). Plain text, linked to the field by `aria-describedby`; they never
 * block Send.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { MentionMenuState } from '@plannotator/ui/hooks/useMentionAutocomplete';
import { inboxApi, type LiveSessionsModel, type TaggableModel } from '../api';
import type { RecipientConnection } from '../deliveryLine';
import { useKeptState } from '../data/keptState';
import { pollThread } from '../data/shownPoll';

/** How often an open reply box reads who can be tagged, so a session that started or stopped shows. */
const TAGGABLE_REFRESH_MS = 10_000;

/**
 * Who the person can tag in this thread, read while `enabled` (the reply box or a comment is open), never while the tab
 * is hidden or the pane `parked` (data/shownPoll.ts). The same answer keeps the held one.
 */
export function useTaggable(threadId: string, enabled: boolean, parked = false) {
  const [model, keepModel] = useKeptState<TaggableModel | null>(null);
  const take = useCallback(async (answer: Promise<TaggableModel>) => {
    try {
      const next = await answer;
      // Only a well-formed answer: an older Inbox (or a stub) leaves nobody to tag.
      keepModel(next && Array.isArray(next.sessions) ? next : null);
    } catch {
      // An older Inbox, or a failed read: nobody to tag; `@` stays text.
    }
  }, []);
  useEffect(() => {
    if (!enabled || parked) return;
    return pollThread(threadId, 'taggable', () => inboxApi.taggable(threadId), take, TAGGABLE_REFRESH_MS);
  }, [take, threadId, enabled, parked]);
  return model;
}

/**
 * How each tagged session of the person's last reply is connected now (the
 * sessions route's `recipients`), read every few seconds while any of them
 * still waits: each line's "Queued", "Sending" and its own Send now.
 */
export function useTagConnections(threadId: string, sessions: readonly string[], enabled: boolean, parked = false) {
  const key = sessions.join(',');
  const [connections, keepConnections] = useKeptState<Record<string, RecipientConnection | null>>({});
  const ask = useCallback(() => inboxApi.sessions(threadId, null, key.split(',')), [threadId, key]);
  const load = useCallback(async (answer?: Promise<LiveSessionsModel>) => {
    if (!key) return;
    try {
      const model = await (answer ?? ask());
      keepConnections(model.recipients ?? {});
    } catch {
      // Unknown: the lines read "Queued … as its next turn".
    }
  }, [ask, key]);
  useEffect(() => {
    // Not while the tab is hidden or the pane parked; once the moment it shows again (data/shownPoll.ts).
    if (!enabled || !key || parked) return;
    return pollThread(threadId, `sessions of ${key}`, ask, load, 3_000);
  }, [ask, load, threadId, enabled, key, parked]);
  return { connections, load };
}
import type { ComponentProps, ReactNode } from 'react';
import { whenTime } from '../format';
import { foundByThread, shownName } from '../atList';
import { isNewAgent, newAgent, type NewAgent } from '../thread/newAgents';
import { HostMarkProvider } from '@plannotator/ui/components/inbox-thread/reply/recipients/hostMarks';
import { INBOX_HOST_MARKS } from '../parts/hostMarks';
import { TagStack as SharedTagStack } from '@plannotator/ui/components/inbox-thread/reply/recipients/TagStack';
import { HostMark, Icon } from '../icons';
import { StartKinds } from './StartKinds';
import { TAG_UPDATE_WORDS, tagHeadsUp, tagModeLine, type TagOption } from '../tags';
import type { TagMode } from '../api';
import { seenBox, type VerticalBox } from '../caretMenu';
import { MAKE_SWARM_WORDS, SWARM_ADD_AFTER, SWARM_ADD_UNDO, swarmAddReaches, type SwarmAddLink } from '../swarm/MakeSwarm';

/** One whole row and the list's padding: the least list ever shown (a sliver of a row is never shown). */
const TAG_LIST_LEAST = 56;

/**
 * Where the menu sits (#3427): ComposerField draws it in FloatingSkillMenu's box, laid over the part of the field the
 * person sees and portaled out of the reply box's scroll region, so nothing cuts it and it hides while the field is out
 * of sight. It hangs above that box (inbox.css), or below it when the list fits only there or there is more room
 * there, and `--ib-tg-room` caps it to that room (`boundary`, the visual viewport under the thread's header) under
 * inbox.css's own caps. Without `boundary` it keeps inbox.css's place.
 *
 * An iPhone with the keyboard up (`data-ib-keyboard-pin`): the thread's foot is a short box that scrolls, and the
 * picker drawn above the field opened behind the header, cut off (approval "inbox-reply-recipient", "fix with it").
 * There it is placed on the screen instead: as wide as the field, above it up to the header, never past it; with no
 * room above the field, over the box from its row (Send's) up.
 */
export function useMenuSpot(field: HTMLTextAreaElement | null, boundary?: (menu: HTMLElement) => VerticalBox | null) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  // Every commit (the field grows as the person types, the list filters); the equality guard converges.
  useLayoutEffect(() => {
    const menu = ref.current;
    const box = menu?.parentElement?.getBoundingClientRect();
    const foot = field?.closest('.ib-pfoot');
    const wrap = field?.closest('.ib-cfield')?.getBoundingClientRect();
    let next: CSSProperties | undefined;
    if (menu && foot && wrap && document.documentElement.hasAttribute('data-ib-keyboard-pin')) {
      const headBottom = foot.closest('.ib-pane')?.querySelector('.ib-phead')?.getBoundingClientRect().bottom ?? 0;
      // Room above the field: there. With the keyboard leaving ~257 px the field starts under the header, so the list
      // covers the box instead, from just above the box's row (Send's) up to the header (as the recipient list does).
      const above = Math.round(wrap.top - 10);
      const row = foot.querySelector('[data-reply-row]')?.getBoundingClientRect();
      const top = above - headBottom - 8 >= 120 || !row ? above : Math.round(row.top - 6);
      const room = Math.max(88, top - headBottom - 8);
      next = { position: 'fixed', top, left: Math.round(wrap.left), width: Math.round(wrap.width), right: 'auto', bottom: 'auto', margin: 0, transform: 'translateY(-100%)', maxHeight: room };
    } else if (menu && box && boundary) {
      const room = boundary(menu) ?? seenBox(menu.ownerDocument.defaultView ?? window);
      // Each side less the list's 6 px gap, 8 px from the room's edge and its border (FloatingSkillMenu's SIDE_CHROME).
      const above = box.top - room.top - 16;
      const below = room.bottom - box.bottom - 16;
      // The list's own height, under the cap inbox.css gives it now; a cap that is only its last room says nothing of it.
      const cap = parseFloat(getComputedStyle(menu).maxHeight);
      const need = Math.min(menu.scrollHeight + 2, Number.isFinite(cap) && cap !== parseFloat(menu.style.getPropertyValue('--ib-tg-room')) ? cap : Infinity);
      const down = need > above && (need <= below || below > above);
      const space = Math.round(Math.max(TAG_LIST_LEAST, down ? below : above));
      if (Number.isFinite(space)) next = { '--ib-tg-room': `${space}px`, ...(down ? { top: '100%', bottom: 'auto', margin: '6px 0 0' } : {}) } as CSSProperties;
    }
    setStyle((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
  });
  return { ref, style };
}

/** How many rows are drawn at first, and how many more once the last ones come near. */
const ROWS_DRAWN = 24;

/** The most the list has been since it opened: it keeps that height while its rows are filtered, so the first row never moves. */
function useHeldHeight(box: { current: HTMLDivElement | null }) {
  const held = useRef(0);
  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu || menu.offsetHeight <= held.current) return;
    held.current = menu.offsetHeight;
    menu.style.setProperty('--ib-tg-held', `${held.current}px`);
  });
  return held.current;
}

const rowTime = (used: number | undefined) => (used ? whenTime(new Date(used).toISOString()) : '');

export function TagPicker({
  id,
  menu,
  options,
  onSelect,
  field = null,
  boundary,
  head,
  label = 'Tag an agent',
  className = '',
}: {
  id: string;
  /** Drawn over the rows and always in sight (Swarm's Add an agent: its search field). */
  head?: ReactNode;
  label?: string;
  className?: string;
  menu: Partial<Omit<MentionMenuState, 'items'>> & Pick<MentionMenuState, 'activeIndex' | 'query' | 'emptyNotice'> & { items: readonly { id: string; label: string; inline?: boolean }[] };
  options: readonly TagOption[];
  onSelect: (index: number) => void;
  /** The field the menu belongs to (the keyboard-up placement reads its foot). */
  field?: HTMLTextAreaElement | null;
  /** The room the menu stays inside, in viewport coordinates (FloatingSkillMenu's). */
  boundary?: (menu: HTMLElement) => VerticalBox | null;
}) {
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const severalProjects = useMemo(() => new Set(options.filter((o) => o.wakes && !isNewAgent(o)).map((o) => o.project)).size > 1, [options]);
  const spot = useMenuSpot(field, boundary);
  const held = useHeldHeight(spot.ref);
  const [drawn, setDrawn] = useState(ROWS_DRAWN);
  const { items, activeIndex, query } = menu;
  const rows = items.map((person) => byId.get(person.id) ?? newAgentRow(person.id, options));
  // The starts under the agents stay in sight on one line; led by "new", they are rows as any.
  const line = items.findIndex((person) => person.inline);
  const foot = line === -1 ? rows.length : line;
  const most = Math.max(drawn, activeIndex !== null && activeIndex < foot ? activeIndex + 8 : 0);
  useLayoutEffect(() => {
    if (activeIndex === null) return;
    const row = spot.ref.current?.querySelector(`[id="${id}-option-${activeIndex}"]`);
    if (activeIndex === 0) spot.ref.current?.scrollTo?.({ top: 0 });
    else if (activeIndex < foot) row?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, query, foot, id, spot.ref]);
  const draw = (option: TagOption | undefined, index: number) => {
    const person = items[index]!;
    const start = isStart(option);
    const blocked = option?.taggable === false;
    const name = !option ? person.label : start ? `New ${option.agent}` : shownName(option);
    const meta = !option ? [] : start ? [option.detail] : [
      option.name && option.name !== option.label && !option.label.startsWith(option.agent) ? option.label : null,
      foundByThread(option, query) ? option.thread : null,
      severalProjects || !option.wakes || name === option.agent ? option.project : null,
      option.computer ?? null,
    ].filter(Boolean);
    const aside = !option || start ? '' : blocked ? TAG_UPDATE_WORDS : !option.wakes ? 'Not woken' : option.here ? 'In this thread' : option.busy ? 'Working' : rowTime(option.used);
    return (
      <div
        key={person.id}
        id={`${id}-option-${index}`}
        role="option"
        aria-selected={activeIndex === index}
        aria-disabled={blocked || undefined}
        className={`ib-tg-opt ib-at-opt${blocked ? ' ib-tg-blocked' : ''}`}
        data-tag-option={person.id}
        data-tag-start={start ? '' : undefined}
        title={option?.full ?? undefined}
        // The pick runs before the textarea loses focus, or the blur would close the menu.
        onMouseDown={(event) => {
          event.preventDefault();
          onSelect(index);
        }}
      >
        {start ? <span className="ib-at-new"><Icon name="plus" size={14} /></span> : <HostMark host={option?.host ?? null} agent={person.id} tip={false} />}
        <span className="ib-tg-on" dir="auto">{name}</span>
        {meta.length > 0 && <span className="ib-tg-od" dir="auto">{meta.join(' · ')}</span>}
        {aside && <span className="ib-at-aside">{aside}</span>}
      </div>
    );
  };
  const list = { id, role: 'listbox', 'aria-label': label };
  const body = items.length === 0 ? (
    <p className="ib-tg-empty">{menu.emptyNotice ?? 'No agent matches.'}</p>
  ) : (
    <>
      <div className="ib-at-rows">{rows.slice(0, Math.min(foot, most)).map(draw)}</div>
      {foot < rows.length && (
        <div className="ib-at-foot">
          <StartKinds starts={rows.slice(foot).filter((row): row is NewAgent => !!row && isNewAgent(row))} first={foot} listId={id} activeIndex={activeIndex} onPick={onSelect} />
        </div>
      )}
    </>
  );
  return (
    <div
      ref={spot.ref}
      className={`ib-tg-menu ib-at ${className}`.trimEnd()}
      data-tag-picker=""
      {...(head ? {} : list)}
      style={{ ...spot.style, ...(held ? { '--ib-tg-held': `${held}px` } : {}) } as CSSProperties}
      onScroll={(event) => {
        const box = event.currentTarget;
        if (drawn < foot && box.scrollTop + box.clientHeight * 2 > box.scrollHeight) setDrawn(drawn + ROWS_DRAWN);
      }}
    >
      {head ? (
        <>
          <div className="ib-at-head">{head}</div>
          <div className="ib-at-list" {...list}>{body}</div>
        </>
      ) : (
        body
      )}
    </div>
  );
}

const isStart = (option: TagOption | undefined): boolean => !!option && isNewAgent(option);

/** A start in another folder is made as it is typed ("@new spaces"), so it is not among the options until it is picked. */
function newAgentRow(id: string, options: readonly TagOption[]): TagOption | undefined {
  const [, agent, at, folderId] = id.split(':');
  const like = options.find((o): o is NewAgent => isNewAgent(o) && o.host === agent);
  const folder = like?.start.folders.find((f) => f.id === folderId);
  return like && folder ? newAgent({ ...like.start, folder, at: Number(at) }) : undefined;
}

/**
 * Several agents on one thread (Lines), their marks overlapping: ui's (inbox-thread/reply/recipients/TagStack.tsx),
 * drawn with the agents' faces (icons.tsx `HostMark`).
 */
export function TagStack(props: ComponentProps<typeof SharedTagStack>) {
  return (
    <HostMarkProvider marks={INBOX_HOST_MARKS}>
      <SharedTagStack {...props} />
    </HostMarkProvider>
  );
}

/** "Goes to" and the heads-ups, for the tags a draft still carries. Nothing while it tags no one. */
export function TagNotes({
  id,
  tagged,
  owner,
  where = 'reply',
}: {
  id?: string;
  tagged: readonly TagOption[];
  /** The session the reply goes to anyway, when known. */
  owner: TagOption | null;
  where?: 'reply' | 'comment';
}) {
  const others = tagged.filter((t) => !t.owner);
  if (others.length === 0) return null;
  const recipients = [...(owner ? [owner] : []), ...others];
  return (
    <div className="ib-tg-notes" id={id} data-tag-notes="">
      <div className="ib-tg-goes" data-tag-goes="">
        <span className="ib-tg-goes-l">Goes to</span>
        {recipients.map((r) => (
          <span key={r.id} className="ib-tg-to" data-tag-recipient={r.id}>
            <HostMark host={r.host} agent={r.id} />
            <span>
              {r.label}
              {r.owner && <i> owns this thread</i>}
            </span>
          </span>
        ))}
      </div>
      {others.map((t) => (
        <p key={t.id} className={`ib-tg-note${t.wakes ? '' : ' ib-tg-warn'}`} data-tag-heads-up={t.wakes ? 'non-owner' : 'not-woken'}>
          <Icon name={t.wakes ? 'info' : 'eyeOff'} size={14} />
          <span>
            <b>{t.label}</b> {tagHeadsUp(t, where).slice(t.label.length + 1)}
          </span>
        </p>
      ))}
    </div>
  );
}

/**
 * The reply box's one line once it tags agents that do not own the thread
 * (approval "inbox-tag-handoff", A2), in place of "Goes to" and the
 * heads-ups: what Send does with them, and the links that switch it ("Asks
 * Claude Code (herdr) · Add instead · Hand off instead"). Plain buttons in
 * the tab order after the field; no shortcut. The words are a polite live
 * region, so a switch is heard.
 */
export function TagModeNote({ id, tagged, mode, onMode, swarm }: { id?: string; tagged: readonly TagOption[]; mode: TagMode; onMode: (mode: TagMode) => void; swarm?: SwarmAddLink }) {
  const line = tagModeLine(tagged, mode);
  if (!line) return null;
  const icon = line.mode === 'handoff' ? 'forward' : line.mode === 'add' ? 'plus' : 'eye';
  // Swarm on, not a swarm, and two or more agents once these are added: Make this a swarm (swarm/MakeSwarm.tsx).
  const offerSwarm = !!swarm && line.mode === 'add' && swarmAddReaches(swarm.agents, tagged.filter((t) => !t.owner).map((t) => t.id));
  const swarmed = offerSwarm && swarm.armed;
  return (
    <p className="ib-tg-mode" id={id} data-tag-mode={line.mode} data-tag-swarm={swarmed ? '' : undefined}>
      <Icon name={icon} size={14} />
      <span aria-live="polite" data-tag-mode-words="">
        {line.lead} <b>{line.names}</b>
        {line.after}
        {swarmed && SWARM_ADD_AFTER}
      </span>
      {line.links.map((link) => (
        <span key={link.mode} className="ib-tg-mode-opt">
          <span className="ib-tg-mode-sep" aria-hidden="true">
            ·
          </span>
          <button type="button" className="ib-tg-mode-link" data-tag-mode-to={link.mode} onClick={() => onMode(link.mode)}>
            {link.label}
          </button>
        </span>
      ))}
      {offerSwarm && (
        <span className="ib-tg-mode-opt">
          <span className="ib-tg-mode-sep" aria-hidden="true">
            ·
          </span>
          <button type="button" className="ib-tg-mode-link" data-tag-make-swarm={swarm.armed ? 'on' : 'off'} onClick={swarm.toggle}>
            {swarm.armed ? SWARM_ADD_UNDO : MAKE_SWARM_WORDS}
          </button>
        </span>
      )}
    </p>
  );
}
