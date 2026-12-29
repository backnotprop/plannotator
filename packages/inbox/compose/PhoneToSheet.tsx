/**
 * New message's To on a phone (approval "inbox-phone-composer-picker"): the sheet the pill in the bottom row opens.
 * A computer keeps ToPicker.tsx; the rows, their order and the filter are the same rules (`compose/model.ts`).
 *
 * - Running sessions, each by its own title (issue #2450) with "<agent> · <project> · <time>" under it; a session
 *   with no title is its agent. A check on the one To names.
 * - Launch on, or two or more machines (approval "inbox-launcher-machine-switch"): "Agents", then "Start new" with one
 *   row per agent kind ("Claude Code", "in kiln-render"); with two or more machines, chips that wrap choose the machine.
 * - The filter on top takes no focus when the sheet opens, so the keyboard stays down and the list has the screen;
 *   a tap on it raises the keyboard and the sheet sits above it. ↓ ↑ and Enter work from it, as in ToPicker.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { BottomSheet } from '../components/BottomSheet';
import { SheetRow } from '../components/SheetRow';
import { Icon } from '../icons';
import { busyWord, hostLabel, type ComposeGroup, type ComposeStart, type ComposeTarget } from './model';
import { startWhere } from './cloudRepos';
import { CLAUDE_CLOUD } from './claudeCloud';
import { MachineChips } from './MachineSwitch';
import { toRowWhen, toRowWhenSpoken } from './toRowWhen';
import { giveStateWords, type ToGive } from './ToPicker';
import { asleepSince, HERE, inParts, pickable, toItemOn, toItems, withPickedStarts, type ToItem, type ToMachine } from './toMachines';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { pickAssistant, useAssistantPicked, useAssistantReady } from '../assistant/assistantStore';
import { AssistantMark } from '../assistant/AssistantMark';

/** The Inbox assistant row's key among the rows the arrows walk. */
const ASSISTANT_ROW_KEY = 'inbox-assistant:row';

export function PhoneToSheet({
  open,
  groups,
  selected,
  onPick,
  onClose,
  start,
  onStart,
  host,
  machines,
  opensOn,
  checked,
  onAdd,
  onAddStart,
  aside,
  assistant,
  give,
}: {
  open: boolean;
  groups: readonly ComposeGroup[];
  /** The session To names, or a start row's key (`toStartKey`). */
  selected: string | null;
  /** `machine`: the linked machine the session is on; null for this computer. */
  onPick: (target: ComposeTarget, machine: string | null) => void;
  onClose: () => void;
  /** Launch on: the agents To offers to start and where. Absent: sessions only. */
  start?: { launch: InboxComposeLaunch; current: { id: string | null; root: string | null } | null } | null;
  onStart?: (start: ComposeStart) => void;
  /** The compose dialog: the sheet is drawn in it (a modal dialog is the top layer). */
  host: HTMLElement | null;
  /** Every machine To can reach, as ToPicker takes them. */
  machines?: readonly ToMachine[];
  /** The machine the chips open on. */
  opensOn?: string;
  /** Sessions also picked (New message's other agents, swarm/useSwarmPicks.tsx): their rows carry the check too. */
  checked?: ReadonlySet<string>;
  /** Add an agent (Swarm), as ToPicker's: a start row is ticked and picked by its key. */
  onAddStart?: (start: ComposeStart, key: string) => void;
  /** Given: each running row not picked carries Add an agent's `+` at its end, which adds it beside To (swarm/useSwarmPicks.tsx). */
  onAdd?: (target: ComposeTarget, machine: string | null) => void;
  /** At the head's right end (New message's Swarm switch on a phone, swarm/useSwarmPicks.tsx). */
  aside?: ReactNode;
  /** Offer "Inbox assistant" (while it is on): only a plain New message's To, as ToPicker's `assistant`. */
  assistant?: boolean;
  /** Giving a Board card, as ToPicker's `give`. */
  give?: ToGive;
}) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(opensOn ?? HERE);
  // Each opening starts with no filter, on the machine To's pick is on.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setChosen(opensOn ?? HERE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const all = useMemo<readonly ToMachine[]>(
    () => machines ?? [{ key: HERE, machine: null, name: '', self: true, asleep: false, since: null, home: null, groups, launch: start ? { agents: start.launch.agents, projects: start.launch.projects } : null, notice: null }],
    [machines, groups, start],
  );
  const typing = query.trim() !== '';
  const parts = inParts(all);
  const items = useMemo(() => {
    const list = toItems({ machines: all, chosen, query, current: start?.current ?? null });
    return onAddStart && checked ? withPickedStarts(list, checked) : list;
  }, [all, chosen, query, start?.current, checked, !onAddStart]);
  const options = useMemo(() => items.filter(pickable), [items]);
  // The Inbox assistant's row (assistant/assistantStore.ts) leads while it is on and nothing is typed, as in ToPicker.
  const assistantRow = useAssistantReady() && assistant === true && !typing && chosen === HERE;
  const assistantPicked = useAssistantPicked();
  const navKeys = useMemo(() => [...(assistantRow ? [ASSISTANT_ROW_KEY] : []), ...options.map((o) => o.key)], [assistantRow, options]);
  // The highlight follows a row's key (the list is read again every 5 s). Null: none, until typing or an arrow key.
  const [hlKey, setHlKey] = useState<string | null>(null);
  const found = navKeys.indexOf(hlKey ?? '');
  const hl = hlKey === null ? -1 : found >= 0 ? found : 0;
  const setHl = (index: number) => setHlKey(navKeys[index] ?? null);
  useLayoutEffect(() => {
    setHlKey(query === '' ? null : (navKeys[0] ?? null));
    // Only the filter, the chips and an opening move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, open, chosen]);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const optionId = (i: number) => `ib-to-o-${uid}-${i}`;
  useLayoutEffect(() => {
    if (hl >= 0) document.getElementById(optionId(hl))?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hl]);
  const pick = (option: ToItem | undefined) => {
    if (option) pickAssistant(false);
    if (option?.type === 'start') onAddStart ? onAddStart(option.start, option.key) : onStart?.(option.start);
    else if (option?.type === 'session') onPick(option.row.target, option.machine.machine);
  };
  const pickAssistantRow = () => {
    pickAssistant(true);
    onClose();
  };
  const onKey = (event: ReactKeyboardEvent) => {
    if (event.defaultPrevented || holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (navKeys.length === 0) return;
      setHl(hl < 0 ? 0 : (hl + (event.key === 'ArrowDown' ? 1 : -1) + navKeys.length) % navKeys.length);
    } else if (event.key === 'Enter' && !(event.target as Element).closest('button')) {
      event.preventDefault();
      if (hl >= 0 && navKeys[hl] === ASSISTANT_ROW_KEY) pickAssistantRow();
      else pick(hl >= 0 ? options.find((o) => o.key === navKeys[hl]) : undefined);
    }
  };
  const indexOf = new Map(navKeys.map((key, i) => [key, i]));
  const assistantIndex = indexOf.get(ASSISTANT_ROW_KEY) ?? -1;

  return (
    <BottomSheet open={open} onClose={onClose} title={give ? 'Give to' : 'To'} host={host} attrs={{ 'data-compose-to-sheet': '' }} aside={aside}>
      <div className="ib-sheet-body" onKeyDown={onKey}>
        <label className="ib-sheet-filter">
          <Icon name="search" size={18} />
          <input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={`ib-to-list-${uid}`}
            aria-activedescendant={hl >= 0 && navKeys[hl] ? optionId(hl) : undefined}
            aria-label="Find an agent or project"
            placeholder="Find an agent or project"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {all.length > 1 && !typing && <MachineChips machines={all} chosen={chosen} onChoose={setChosen} />}
        <div className="ib-sheet-list" role="listbox" id={`ib-to-list-${uid}`} aria-label="Live agent sessions">
          {assistantRow && (
            <SheetRow
              id={optionId(assistantIndex)}
              lead={
                <span className="ib-sheet-mark">
                  <AssistantMark size={17} />
                </span>
              }
              title="Inbox assistant"
              detail="picks where it goes"
              selected={assistantPicked}
              highlighted={assistantIndex === hl}
              end={assistantPicked && <Icon name="check" size={18} className="ib-sheet-check" />}
              attrs={{ 'data-compose-assistant': '' }}
              onClick={pickAssistantRow}
            />
          )}
          {items.length === 0 && <div className="ib-sheet-none">{typing && parts ? `Nothing matches “${query.trim()}”` : (give?.none ?? 'No live session matches.')}</div>}
          {items.map((item) => {
            const i = indexOf.get(item.key) ?? -1;
            if (item.type === 'cap') {
              return (
                <div key={item.key} className="ib-sheet-cap" aria-hidden="true" data-compose-cap={item.key.split(':')[1]}>
                  {item.words}
                </div>
              );
            }
            if (item.type === 'head') {
              const m = item.machine;
              return (
                <div key={item.key} className="ib-sheet-cap ib-cp-mhd" aria-hidden="true" data-compose-machine-head={m.key}>
                  <Icon name={m.asleep ? 'moon' : 'laptop'} size={14} />
                  <bdi>{m.name}</bdi>
                  {(m.self || m.asleep) && <span>· {m.self ? 'this computer' : asleepSince(m)}</span>}
                </div>
              );
            }
            if (item.type === 'notice') {
              return (
                <div key={item.key} className="ib-sheet-none" data-compose-start-notice="">
                  {item.words}
                </div>
              );
            }
            if (item.type === 'missing') {
              return <SheetRow key={item.key} host={item.agent} title={item.name} disabled end={<span className="ib-cp-stend">Not on {item.machine.name}</span>} attrs={{ 'data-compose-start-missing': item.agent }} />;
            }
            const on = toItemOn(item, selected, typing) || ((item.type === 'session' || !!onAddStart) && !!checked?.has(item.key));
            const check = on && <Icon name="check" size={18} className="ib-sheet-check" />;
            if (item.type === 'start') {
              const s = item.start;
              const m = item.machine;
              return (
                <SheetRow
                  key={item.key}
                  id={optionId(i)}
                  host={s.agent}
                  title={give ? `New ${s.name}` : item.another ? `Another ${s.name}` : s.name}
                  // A phone's row has no room for the reason at its end: it takes the project's line.
                  detail={item.off ?? `in ${startWhere(s)}`}
                  selected={on}
                  highlighted={i >= 0 && i === hl}
                  disabled={item.off !== undefined}
                  end={item.off === undefined && (give?.model(s, m.machine) || check || (m.asleep ? <span className="ib-cp-stend">starts when it's back</span> : null))}
                  ariaLabel={`${item.another ? 'Another new' : 'New'} ${s.name} session in ${startWhere(s)}${m.machine ? `, on ${m.name}` : ''}${item.off === undefined ? '' : `. ${item.off}`}`}
                  attrs={{ 'data-compose-start': s.cloud ? CLAUDE_CLOUD : s.agent, 'data-compose-start-machine': m.key, 'data-compose-start-project': s.project.name }}
                  onClick={() => pick(item)}
                />
              );
            }
            const { target } = item.row;
            if (give) {
              const state = giveStateWords(target, item.machine.asleep);
              return (
                <SheetRow
                  key={item.key}
                  id={i >= 0 ? optionId(i) : undefined}
                  host={target.host}
                  agent={target.session}
                  title={hostLabel(target.host, target.runtime)}
                  detail={[target.label, target.project.name, state].filter(Boolean).join(' · ')}
                  highlighted={i >= 0 && i === hl}
                  disabled={item.machine.asleep}
                  attrs={{ 'data-compose-session': target.session, 'data-compose-project': target.project.name, 'data-compose-session-machine': item.machine.key }}
                  onClick={() => pick(item)}
                />
              );
            }
            const agent = hostLabel(target.host, target.runtime);
            // Where it lives, working, or when it started: what the computer's list says (toRowWhen.ts).
            const when = toRowWhen(target, parts);
            const asleep = item.machine.asleep;
            const state = parts && (asleep || busyWord(target)) ? <span className="ib-cp-stend" data-compose-state="">{asleep ? 'asleep' : busyWord(target)}</span> : null;
            const add = onAdd && !on && !asleep && (
              <button
                type="button"
                className="ib-swarm-add"
                data-compose-add-agent={target.session}
                // Its name, then the row's (which agent it adds): "Add an agent" alone on every row told them apart by nothing.
                id={i >= 0 ? `${optionId(i)}-add` : undefined}
                aria-label="Add an agent"
                aria-labelledby={i >= 0 ? `${optionId(i)}-add ${optionId(i)}` : undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  onAdd(target, item.machine.machine);
                }}
              >
                <Icon name="plus" size={16} />
              </button>
            );
            return (
              <SheetRow
                key={item.key}
                id={i >= 0 ? optionId(i) : undefined}
                host={target.host}
                agent={target.session}
                // A session with a title leads with it and names its agent under it; one without is its agent.
                title={target.label ?? agent}
                detail={[target.label ? agent : null, target.project.name, when?.words].filter(Boolean).join(' · ')}
                selected={on}
                highlighted={i >= 0 && i === hl}
                // An asleep machine's agents can't take a message now: shown, as the sidebar shows them, not picked.
                disabled={asleep}
                end={check || (add ? <>{state}{add}</> : state)}
                ariaLabel={`${agent}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${toRowWhenSpoken(when)}`}
                attrs={{ 'data-compose-session': target.session, 'data-compose-project': target.project.name, 'data-compose-session-machine': item.machine.key, 'data-session-label': target.label ? '' : undefined }}
                onClick={() => pick(item)}
              />
            );
          })}
        </div>
        {give?.foot}
      </div>
    </BottomSheet>
  );
}
