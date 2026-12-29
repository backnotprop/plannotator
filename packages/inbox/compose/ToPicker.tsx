import { placeSuffix, useAgentPlaces } from '../agents/placeMark';
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { HostMark, Icon } from '../icons';
import { ProjectName } from '../components/ProjectName';
import { isTextCut, ProjectTipText, Tip } from '../components/Tip';
import { tildePath, whenTime } from '../format';
import { splitPath } from '../agents';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { INBOX_OFF_LABEL } from '@plannotator/core/inbox-delivery-line';
import { busyWord, hostLabel, splitProjectName, type ComposeGroup, type ComposeStart, type ComposeTarget } from './model';
import { startWhere } from './cloudRepos';
import { CLAUDE_CLOUD } from './claudeCloud';
import { MachineSwitch } from './MachineSwitch';
import { asleepSince, HERE, inParts, pickable, toItemOn, toItems, withPickedStarts, type ToItem, type ToMachine } from './toMachines';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { isCloudTarget, sessionNameAfter, useSessionNames } from './sessionNames';
import { apartTails } from './sessionApart';
import { toRowWhen, toRowWhenSpoken } from './toRowWhen';
import { pickAssistant, useAssistantPicked, useAssistantReady } from '../assistant/assistantStore';
import { AssistantMark } from '../assistant/AssistantMark';

/** The Inbox assistant row's key among the rows the arrows walk (no session or start row has one like it). */
const ASSISTANT_KEY = 'inbox-assistant:row';

/**
 * The To picker (compose; approval "inbox-compose-to-picker"): a filter field
 * over one listbox of live sessions, one line each: the agent's mark and
 * name, the project, its folder (muted, cut in the middle), a check on the
 * chosen one. On a phone two lines each (inbox.css): the project's whole name
 * goes under the agent, since To there has room for only part of it. A start
 * time shows only where one project has two or more live sessions. The current project first, then the most recently active.
 * ↓ ↑ move a wrapping highlight, Enter picks, Escape closes the picker only
 * (the dialog stays), typing filters by host, label, project and last subject.
 * A session with a label (approval "inbox-session-label") shows it in the
 * project's place, with the project after it on a phone.
 * With nobody in To it opens with no row highlighted, so Enter picks nothing
 * (the first row is the session last sent to: one Enter must not bring back
 * the auto-fill compose dropped); typing or an arrow key highlights the first row.
 * Focus stays in the filter (`aria-activedescendant`).
 *
 * Launch on (`start`), or `machines` (approval "inbox-launcher-machine-switch", `toMachines.ts`): "Agents" then
 * "Start new", one row per agent kind ("+ Claude Code in kiln-render"); with two or more machines a switch on top
 * shows one machine at a time, each running row ends in its state, and typing looks across every machine.
 */
export function ToPicker({
  groups,
  selected,
  home,
  phone,
  onPick,
  onClose,
  start,
  onStart,
  machines,
  opensOn,
  checked,
  onAddStart,
  includeWorkers,
  assistant,
  give,
}: {
  groups: readonly ComposeGroup[];
  /** The session To names, or a start row's key (`toStartKey`). */
  selected: string | null;
  home: string | null;
  phone: boolean;
  /** `machine`: the linked machine the session is on; null for this computer. */
  onPick: (target: ComposeTarget, machine: string | null) => void;
  onClose: () => void;
  /** Launch on: the agents To offers to start and where (`GET /api/inbox/sessions` `launch`). Absent: sessions only, as always. */
  start?: { launch: InboxComposeLaunch; current: { id: string | null; root: string | null } | null } | null;
  onStart?: (start: ComposeStart) => void;
  /** Every machine To can reach (compose): `groups` and `start` then only give the current project. Absent: this computer's `groups` and `start`. */
  machines?: readonly ToMachine[];
  /** The machine the switch opens on (the one To's pick is on). */
  opensOn?: string;
  /** Add an agent (Swarm): a start row is ticked and picked by its key, as a session is; never To's own start. */
  onAddStart?: (start: ComposeStart, key: string) => void;
  /** Sessions also picked (New message's other agents, swarm/useSwarmPicks.tsx): their rows carry the check too. */
  checked?: ReadonlySet<string>;
  includeWorkers?: boolean;
  /**
   * Offer "Inbox assistant" (while it is on): only a plain New message's To. Never New review, a PR hand-off, a Board
   * card, a coordinator, the tour or another computer's compose, whose Send carries more than words and files.
   */
  assistant?: boolean;
  /** Giving a Board card (board/GiveList.tsx): a press on a row gives it at once. */
  give?: ToGive;
}) {
  const [query, setQuery] = useState('');
  const nameOf = useSessionNames();
  const places = useAgentPlaces();
  const all = useMemo<readonly ToMachine[]>(
    () => machines ?? [{ key: HERE, machine: null, name: '', self: true, asleep: false, since: null, home, groups, launch: start ? { agents: start.launch.agents, projects: start.launch.projects } : null, notice: null }],
    [machines, groups, start, home],
  );
  const [chosen, setChosen] = useState(opensOn ?? HERE);
  const typing = query.trim() !== '';
  const many = all.length > 1;
  const items = useMemo(() => {
    const list = toItems({ machines: all, chosen, query, includeWorkers, current: start?.current ?? null });
    return onAddStart && checked ? withPickedStarts(list, checked) : list;
  }, [all, chosen, query, includeWorkers, start?.current, checked, !onAddStart]);
  // Folders of the same name in different places ("~/work/api", "~/oss/api"): their parent stays whole too, so the
  // rows tell them apart where the path is cut.
  const twins = useMemo(() => {
    const roots = new Map<string, Set<string>>();
    for (const item of items) {
      if (item.type !== 'session') continue;
      const root = item.row.target.project.root;
      const name = lastFolderName(root);
      roots.set(name, (roots.get(name) ?? new Set()).add(root));
    }
    return new Set([...roots].filter(([, all]) => all.size > 1).map(([name]) => name));
  }, [items]);
  // Two named rows that would read the same (one name, one agent, one project): each says the end of its folder, or its
  // worktree, in its muted part (sessionApart.ts). Rows that read apart stay as they are.
  const apart = useMemo(() => (phone ? new Map<string, string>() : apartTails(items.flatMap((item) => (item.type === 'session' ? [item.row.target] : [])), nameOf)), [items, nameOf, phone]);
  const options = useMemo(() => items.filter(pickable), [items]);
  // Parts and states at the row's end only where something can start or there is a switch: the Board's New card keeps its plain rows.
  const parts = inParts(all);
  // The highlight follows a row's key, not its number: the list is read again
  // every 5 s, and a re-read that moves rows must not move the highlight.
  // `null`: no row highlighted (-1), only while To is empty and nothing was typed or arrowed.
  const [hlKey, setHlKey] = useState<string | null>(null);
  const assistantReady = useAssistantReady();
  const assistantPicked = useAssistantPicked();
  // The Inbox assistant's row (assistant/assistantStore.ts) leads the list while it is on and nothing is typed, and the
  // arrows and Enter reach it as any other row. Only where the caller offers it (a plain New message), on this computer.
  const assistantRow = assistant === true && assistantReady && !typing && chosen === HERE;
  const navKeys = useMemo(() => [...(assistantRow ? [ASSISTANT_KEY] : []), ...options.map((o) => o.key)], [assistantRow, options]);
  const found = navKeys.indexOf(hlKey ?? '');
  const hl = hlKey === null ? -1 : found >= 0 ? found : 0;
  const setHl = (index: number) => setHlKey(navKeys[index] ?? null);
  const pickAssistantRow = () => {
    pickAssistant(true);
    onClose();
  };
  const pick = (option: ToItem | undefined) => {
    if (option) pickAssistant(false);
    if (option?.type === 'start') onAddStart ? onAddStart(option.start, option.key) : onStart?.(option.start);
    else if (option?.type === 'session') onPick(option.row.target, option.machine.machine);
  };
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const optionId = (i: number) => `ib-cp-o-${uid}-${i}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLDivElement>(null);

  // The highlight starts on the row To names, else on no row (To empty); a filter snaps it to the first row, and
  // another machine starts with none.
  useLayoutEffect(() => {
    const at = options.find((o) => toItemOn(o, selected, typing));
    if (query === '') setHlKey(assistantPicked && assistantRow ? ASSISTANT_KEY : at ? at.key : null);
    else setHl(0);
    // Only the filter and the switch move it; the re-read keeps the row it is on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, chosen]);
  useEffect(() => inputRef.current?.focus(), []);
  useLayoutEffect(() => {
    document.getElementById(optionId(hl))?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hl]);
  // A press outside closes it (the To button toggles it itself).
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target && !ref.current?.contains(target) && !target.closest('[data-compose-to], [data-compose-choices]')) onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const onKey = (event: ReactKeyboardEvent) => {
    if (holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'Escape') {
      // The picker only: the dialog's own Escape never sees this one.
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (navKeys.length === 0) return;
      // Nothing highlighted yet: either arrow lands on the first row.
      if (hl < 0) {
        setHl(0);
        return;
      }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHl((hl + step + navKeys.length) % navKeys.length);
      return;
    }
    if (event.key === 'Enter') {
      // A button in the list (a new agent's model) takes its own Enter.
      if ((event.target as Element).closest('button')) return;
      event.preventDefault();
      // Nothing highlighted: Enter picks nothing.
      if (hl >= 0 && navKeys[hl] === ASSISTANT_KEY) pickAssistantRow();
      else pick(hl >= 0 ? options.find((o) => o.key === navKeys[hl]) : undefined);
    }
  };

  const optionIndex = new Map(navKeys.map((key, i) => [key, i]));
  const assistantIndex = optionIndex.get(ASSISTANT_KEY) ?? -1;
  const rowProps = (item: ToItem) => {
    const i = optionIndex.get(item.key) ?? -1;
    return {
      id: i >= 0 ? optionId(i) : undefined,
      role: 'option' as const,
      'aria-selected': i >= 0 && i === hl,
      onPointerMove: () => i >= 0 && i !== hl && setHl(i),
      onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
      onClick: () => pick(item),
      hl: i >= 0 && i === hl,
    };
  };

  return (
    <div className="ib-cp-picker" ref={ref} data-compose-picker="" data-phone={phone ? '' : undefined} onKeyDown={onKey}>
      {phone && (
        <div className="ib-cp-pickhead">
          <button type="button" className="ib-cp-back" onClick={onClose}>
            <Icon name="chevL" size={16} />
            Back
          </button>
          <span>To</span>
        </div>
      )}
      <div className="ib-cp-filter">
        <Icon name="search" size={14} />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={`ib-cp-list-${uid}`}
          aria-activedescendant={hl >= 0 && navKeys[hl] ? optionId(hl) : undefined}
          aria-label={give ? 'Give to' : 'Find an agent or project'}
          placeholder={give ? 'Give to…' : 'Find an agent or project'}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {/* Typing looks across every machine: the switch steps aside. */}
      {many && !typing && <MachineSwitch machines={all} chosen={chosen} onChoose={setChosen} />}
      <div
        className="ib-cp-list"
        role="listbox"
        id={`ib-cp-list-${uid}`}
        aria-label="Live agent sessions"
        data-session-labels={items.some((item) => item.type === 'session' && item.row.target.label) ? '' : undefined}
        data-session-names={!phone && items.some((item) => item.type === 'session' && nameOf(item.row.target)) ? '' : undefined}
      >
        {/* The Inbox assistant (assistant/assistantStore.ts): first, only while it is on; it picks where the message goes. */}
        {assistantRow && (
          <div
            id={optionId(assistantIndex)}
            role="option"
            aria-selected={assistantIndex === hl}
            className={`ib-cp-opt${assistantIndex === hl ? ' ib-hl' : ''}`}
            data-compose-assistant=""
            onPointerMove={() => assistantIndex !== hl && setHl(assistantIndex)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={pickAssistantRow}
          >
            <span className="ib-mk">
              <AssistantMark />
            </span>
            <b className="ib-cp-oa">Inbox assistant</b>
            <span className="ib-cp-op ib-cp-om">picks where it goes</span>
            <span className="ib-cp-check" aria-hidden="true">
              {assistantPicked && <Icon name="check" size={15} />}
            </span>
          </div>
        )}
        {items.length === 0 && <div className="ib-cp-none">{typing && parts ? `Nothing matches “${query.trim()}”` : (give?.none ?? 'No live session matches.')}</div>}
        {items.map((item) => {
          if (item.type === 'cap') {
            return (
              <div key={item.key} className="ib-cp-cap" aria-hidden="true" data-compose-cap={item.key.split(':')[1]}>
                {item.words}
              </div>
            );
          }
          if (item.type === 'head') {
            const m = item.machine;
            return (
              <div key={item.key} className="ib-cp-mhd" aria-hidden="true" data-compose-machine-head={m.key}>
                <Icon name={m.asleep ? 'moon' : 'laptop'} size={14} />
                <bdi>{m.name}</bdi>
                {(m.self || m.asleep) && <span>· {m.self ? 'this computer' : asleepSince(m)}</span>}
              </div>
            );
          }
          if (item.type === 'notice') {
            return (
              <div key={item.key} className="ib-cp-opt ib-cp-fnotice" aria-disabled="true" data-compose-start-notice="">
                <Icon name="info" size={15} />
                <span className="ib-cp-op">{item.words}</span>
              </div>
            );
          }
          if (item.type === 'missing') {
            return (
              <div key={item.key} className="ib-cp-opt ib-cp-st" role="option" aria-selected={false} aria-disabled="true" data-compose-start-missing={item.agent}>
                <span className="ib-cp-plus" aria-hidden="true">
                  <Icon name="plus" size={12} />
                </span>
                <span className="ib-cp-stk">{item.name}</span>
                <span className="ib-cp-stend">Not on {item.machine.name}</span>
              </div>
            );
          }
          if (item.type === 'start') {
            const s = item.start;
            const { hl: on, ...props } = rowProps(item);
            const m = item.machine;
            return (
              <div
                key={item.key}
                {...(item.off === undefined ? props : { role: 'option' as const, 'aria-selected': false, 'aria-disabled': 'true' as const })}
                aria-label={`${item.another ? 'Another new' : 'New'} ${s.name} session in ${startWhere(s)}${m.machine ? `, on ${m.name}` : s.cloud ? '' : `, ${tildePath(s.project.root, m.home)}`}${item.off === undefined ? '' : `. ${item.off}`}`}
                className={`ib-cp-opt ib-cp-st ib-cp-start${on ? ' ib-hl' : ''}`}
                data-compose-start={s.cloud ? CLAUDE_CLOUD : s.agent}
                data-compose-start-machine={m.key}
                data-compose-start-project={s.project.name}
              >
                <span className="ib-cp-plus" aria-hidden="true">
                  <Icon name="plus" size={12} />
                </span>
                <HostMark host={s.agent} />
                <span className="ib-cp-stk">{give ? `New ${s.name}` : item.another ? `Another ${s.name}` : s.name}</span>
                <span className="ib-cp-stin" dir="auto">
                  in {startWhere(s)}
                </span>
                {give?.model(s, m.machine)}
                {item.off !== undefined ? <span className="ib-cp-stend">{item.off}</span> : m.asleep && !toItemOn(item, selected, typing) && <span className="ib-cp-stend">starts when it's back</span>}
                <span className="ib-cp-check" aria-hidden="true">
                  {(toItemOn(item, selected, typing) || (!!onAddStart && checked?.has(item.key))) && <Icon name="check" size={15} />}
                </span>
              </div>
            );
          }
          const { target, started } = item.row;
          const folder = tildePath(target.project.root, item.machine.home);
          const { hl: on, ...props } = rowProps(item);
          if (give) return <GiveRow key={item.key} item={item} on={on} props={props} name={nameOf(target)} tail={apart.get(target.session)} />;
          const chosenRow = toItemOn(item, selected, typing) || !!checked?.has(item.key);
          // An asleep machine's agents can't take a message now: shown, as the sidebar shows them, not picked.
          const asleep = item.machine.asleep;
          // A computer's row leads with the session's name, as the sidebar names it (sessionNames.tsx); none: as before.
          const name = phone ? null : nameOf(target);
          const cloud = isCloudTarget(target);
          const tail = name ? apart.get(target.session) : undefined;
          // Where it lives, working, or when it started: what a phone's sheet says too (toRowWhen.ts).
          const when = toRowWhen(target, parts);
          return (
            <div
              key={item.key}
              {...(asleep ? { role: 'option' as const, 'aria-selected': false, 'aria-disabled': 'true' as const } : props)}
              aria-label={
                (name
                  ? `${name}, ${cloud ? 'cloud agent' : `${hostLabel(target.host, target.runtime)} in ${target.project.name}, ${folder}${tail ? `, ${tail}` : ''}`}${toRowWhenSpoken(when)}`
                  : `${hostLabel(target.host, target.runtime)}${target.label ? `, ${target.label},` : ''} in ${target.project.name}, ${folder}${target.place ? `, ${target.place.line}` : started ? `, started ${started}` : ''}`) + placeSuffix(places.get(target.session))
              }
              className={`ib-cp-opt${on ? ' ib-hl' : ''}`}
              data-compose-session={target.session}
              data-compose-project={target.project.name}
              data-compose-session-machine={item.machine.key}
              data-compose-named={name ? '' : undefined}
            >
              <HostMark host={target.host} agent={target.session} />
              {name ? (
                <Tip content={name} cut>
                  <b className="ib-cp-oa" dir="auto">
                    {name}
                  </b>
                </Tip>
              ) : (
                <b className="ib-cp-oa">{hostLabel(target.host, target.runtime)}</b>
              )}
              {name ? (
                // The name wins (inbox.css `.ib-cp-ok`): after it, one cell over the project, folder and time columns,
                // where its agent and project give way first, then its time, shown whole or not at all.
                <span className="ib-cp-ok" data-compose-named-end="">
                  {/* Its agent and project, muted; the folder in its Tip. */}
                  <Tip content={cloud ? null : <ProjectTipText name={tail ? `${target.project.name} · ${tail}` : target.project.name} root={folder} />}>
                    {tail ? (
                      // What tells twins apart stays whole: "Claude Code · harbor" before it gives way first (inbox.css).
                      <span className="ib-cp-op ib-cp-om ib-cp-oma" dir="auto" data-compose-named-after="">
                        <span className="ib-cp-omh">{sessionNameAfter(target)}</span>
                        <bdi className="ib-cp-omt" data-compose-apart="">{` · ${tail}`}</bdi>
                      </span>
                    ) : (
                      <span className="ib-cp-op ib-cp-om" dir="auto" data-compose-named-after="">
                        {sessionNameAfter(target)}
                      </span>
                    )}
                  </Tip>
                  {/* Where it lives (a Rex pane) where Rex says, else working, else when it started; a cloud agent: none. */}
                  <Tip content={target.place ? `${target.place.line} · started ${whenTime(target.started_at)}` : null}>
                    <span className="ib-cp-os" data-compose-started={target.place || cloud ? undefined : whenTime(target.started_at)} data-compose-place={target.place ? '' : undefined}>
                      {when?.kind === 'place' ? <bdi>{when.words}</bdi> : when ? when.words : null}
                    </span>
                  </Tip>
                </span>
              ) : (
                <>
                  {target.label ? (
                    <Tip content={target.label} cut>
                      <span className="ib-cp-op" dir="auto" data-session-label="">
                        <bdi className="ib-cp-ol">{target.label}</bdi>
                        {phone && <span className="ib-cp-olp">{` · ${target.project.name}`}</span>}
                      </span>
                    </Tip>
                  ) : (
                    <span className="ib-cp-op" dir="auto">
                      {phone ? target.project.name : <ProjectName name={target.project.name} />}
                    </span>
                  )}
                  <FolderPath path={folder} names={twins.has(lastFolderName(target.project.root)) ? 2 : 1} />
                  {/* Where it lives (a Rex pane, as Rex names it now) tells two sessions of a project apart better than a time. */}
                  <Tip content={target.place ? (started ? `${target.place.line} · started ${started}` : target.place.line) : started ? `Started ${started}` : null}>
                    <span className="ib-cp-os" data-compose-started={target.place ? undefined : (started ?? undefined)} data-compose-place={target.place ? '' : undefined}>
                      {target.place ? <bdi>{target.place.line}</bdi> : started ? started : null}
                    </span>
                  </Tip>
                </>
              )}
              <span className="ib-cp-check" aria-hidden="true" data-compose-state={(parts || target.inbox_off) && !chosenRow ? '' : undefined}>
                {chosenRow ? <Icon name="check" size={15} /> : parts ? (asleep ? 'asleep' : busyWord(target)) : target.inbox_off ? INBOX_OFF_LABEL : null}
              </span>
            </div>
          );
        })}
      </div>
      {give?.foot}
    </div>
  );
}

export interface ToGive {
  /** A new agent's model button. */
  model: (start: ComposeStart, machine: string | null) => ReactNode;
  /** Under the list: what the agent gets. */
  foot: ReactNode;
  /** Nothing is running and nothing can start, or not known yet. */
  none: string;
}

/** What happens when a card is given to this agent now. */
export const giveStateWords = (target: ComposeTarget, asleep: boolean): string | null =>
  asleep ? 'Asleep' : target.busy === true && !target.inbox_off ? (target.reads_now ? 'Working, reads it now' : 'Working, takes it next') : busyWord(target);

function GiveRow({ item, on, props, name, tail }: { item: Extract<ToItem, { type: 'session' }>; on: boolean; props: HTMLAttributes<HTMLDivElement>; name: string | null; tail: string | undefined }) {
  const { target } = item.row;
  const asleep = item.machine.asleep;
  const state = giveStateWords(target, asleep);
  const where = [name ?? target.label, isCloudTarget(target) ? null : target.project.name, tail].filter(Boolean).join(' · ');
  return (
    <div
      {...(asleep ? { role: 'option' as const, 'aria-selected': false, 'aria-disabled': 'true' as const } : props)}
      aria-label={[hostLabel(target.host, target.runtime), where, state].filter(Boolean).join(', ')}
      className={`ib-cp-opt ib-cp-st ib-give-row${on ? ' ib-hl' : ''}`}
      data-compose-session={target.session}
      data-compose-project={target.project.name}
      data-compose-session-machine={item.machine.key}
    >
      <HostMark host={target.host} agent={target.session} />
      <b className="ib-give-kind">{hostLabel(target.host, target.runtime)}</b>
      <Tip content={where} cut>
        <span className="ib-give-where" dir="auto">
          {where}
        </span>
      </Tip>
      {state && <span className="ib-cp-stend">{state}</span>}
      {on && !asleep && (
        <span className="ib-give-go" aria-hidden="true">
          Give
          <Icon name="send" size={14} />
        </span>
      )}
    </div>
  );
}

/**
 * To's detail after the agent's name, always one line: "· main · workspaces/worktrees".
 * The folder's own name stays whole while it fits; the parents (`splitProjectName`)
 * give way first, cut with "…", and drop out entirely once only a sliver of them
 * would show (they wrap onto a line the box hides); a folder name too long for
 * the row is then cut with its own "…". The whole name and folder in a tooltip while
 * anything is cut; on a phone the picker shows it whole. A session's `label` leads
 * and stays whole in the folder's place, and the project gives way as the parents
 * do ("· Fix login redirect · ai-collab"); a " · " inside the label splits nothing. `apart`: what tells the session
 * from another that reads the same (sessionApart.ts): its Tip always opens and says it after the project.
 */
export function SessionDetail({ name, root, suffix, label, apart }: { name: string; root: string | null; suffix?: string; label?: string; apart?: string | null }) {
  const { folder, parents } = label ? { folder: label, parents: name } : splitProjectName(name);
  const whole = `${label ? `${label} · ${name}` : name}${apart ? ` · ${apart}` : ''}`;
  return (
    <Tip content={root ? <ProjectTipText name={whole} root={root} /> : whole} when={apart ? undefined : detailCut}>
      <span className="ib-cp-tod" data-compose-detail="">
        {/* The spaces read in the text (copy, `textContent`); the gaps draw them. */}
        <span className="ib-cp-tdsep">{'· '}</span>
        <span className="ib-cp-tdw">
          <bdi className="ib-cp-tdf" data-cut="">
            {label ? folder : <ProjectName name={folder} />}
          </bdi>
          {parents && (
            <span className="ib-cp-tdp" data-cut="">
              {' · '}
              <bdi>{parents}</bdi>
            </span>
          )}
        </span>
        {suffix && <span className="ib-cp-tdsuf">{` · ${suffix}`}</span>}
      </span>
    </Tip>
  );
}

/** Whether any part of To's detail is cut or dropped (wrapped below the one line the box shows). */
function detailCut(trigger: Element): boolean {
  const bottom = (trigger.querySelector('.ib-cp-tdw') ?? trigger).getBoundingClientRect().bottom;
  return [...trigger.querySelectorAll('[data-cut]')].some((part) => isTextCut(part) || part.getBoundingClientRect().top >= bottom - 1);
}

const lastFolderName = (root: string) => root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? root;

export { folderTails } from './sessionApart';

/** The path cut before its last `names` folder names (the tail that stays whole), or as `splitPath` cuts it. */
export function splitFolderTail(path: string, names: number): { head: string; tail: string } {
  if (names < 2) return splitPath(path);
  let cut = path.length;
  for (let n = 0; n < names && cut > 0; n++) cut = path.lastIndexOf('/', cut - 1);
  return cut > 0 && path.length - cut <= 48 ? { head: path.slice(0, cut + 1), tail: path.slice(cut + 1) } : splitPath(path);
}

/**
 * A project folder on one line, cut in the middle: the leading folders shrink with "…", the last name stays (the last
 * `names` names: To keeps a parent when two folders share a name); the whole path in a tooltip while it is cut.
 */
export function FolderPath({ path, drive, names = 1 }: { path: string; drive?: { name: string; folders: readonly string[] } | null; names?: number }) {
  if (drive) {
    // A folder on a drive: "Studio SSD › footage-tools". The drive's name and the last folder stay whole; the folders
    // between are cut first.
    const last = drive.folders[drive.folders.length - 1];
    const middle = drive.folders.slice(0, -1);
    const SEP = '\u00a0›\u00a0';
    return (
      <Tip content={path} when={(trigger) => isTextCut(trigger.querySelector('.ib-cp-ofh')) || isTextCut(trigger.querySelector('.ib-cp-oft')) || isTextCut(trigger)}>
        <span className="ib-cp-of" dir="ltr" data-folder-drive-path="">
          <span className="ib-cp-ofd">
            <bdi>{drive.name}</bdi>
          </span>
          {middle.length > 0 && (
            <span className="ib-cp-ofh">
              {middle.map((name, index) => (
                <Fragment key={index}>
                  {SEP}
                  <bdi>{name}</bdi>
                </Fragment>
              ))}
            </span>
          )}
          {last !== undefined && (
            <span className="ib-cp-oft">
              {SEP}
              <bdi>{last}</bdi>
            </span>
          )}
        </span>
      </Tip>
    );
  }
  const split = splitFolderTail(path, names);
  // The slash before the last name stays with it, so a cut reads "~/pando/proj…/main".
  const moveSlash = split.head.endsWith('/') && split.head.length > 1;
  const head = moveSlash ? split.head.slice(0, -1) : split.head;
  const tail = moveSlash ? `/${split.tail}` : split.tail;
  const segments = (part: string) =>
    part.split('/').map((name, index, all) => (
      <Fragment key={index}>
        {name && <bdi>{name}</bdi>}
        {index < all.length - 1 && '/'}
      </Fragment>
    ));
  return (
    <Tip content={path} when={(trigger) => isTextCut(trigger.querySelector('.ib-cp-ofh')) || isTextCut(trigger.querySelector('.ib-cp-oft')) || isTextCut(trigger)}>
      <span className="ib-cp-of" dir="ltr">
        <span className="ib-cp-ofh">{segments(head)}</span>
        <span className="ib-cp-oft">{segments(tail)}</span>
      </span>
    </Tip>
  );
}
