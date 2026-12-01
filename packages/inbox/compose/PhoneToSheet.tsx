/**
 * New message's To on a phone (approval "inbox-phone-composer-picker"): the sheet the pill in the bottom row opens.
 * Its order is the who panel's (approval "new-message-launcher-v3", agent menu round 5; shot who-r5-r4-390-light), by the
 * same rules (whoItems.ts):
 *
 * - "Running sessions": one flat list, newest first, every one (no "N more running"); two lines each, "Claude Code ·
 *   deploy-notes" over "harbor · Working", the start time at the right. A check on the one To names. Two rows that
 *   would read the same name their folder (or computer) after the project (`whoTwins`, the who panel's rule).
 * - A foot that stays put under the list: "New session in <project>" over one row of quiet agent buttons (mark and
 *   full name). Another computer's agents that can't start there say why under them, in core's words.
 * - Two or more computers: chips choose the computer (approval "inbox-launcher-machine-switch"); typing looks across
 *   every one, the chips aside: the foot then has one caption per computer and project the words match, each naming its
 *   computer ("New session in ledger on Laptop").
 * - The filter on top takes no focus when the sheet opens, so the keyboard stays down and the list has the screen;
 *   a tap on it raises the keyboard and the sheet sits above it. ↓ ↑ walk the sessions, then the agents; Enter picks.
 */
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { BottomSheet } from '../components/BottomSheet';
import { SheetRow } from '../components/SheetRow';
import { whenTime } from '../format';
import { HostMark, Icon } from '../icons';
import { busyWord, hostLabel, type ComposeGroup, type ComposeStart, type ComposeTarget } from './model';
import { MachineChips } from './MachineSwitch';
import { HERE, type ToMachine } from './toMachines';
import { whoItems, whoOn, whoTwins, type WhoSession, type WhoStart, type WhoStartGroup } from './whoItems';
import { NotReadyFix } from './WhoPanel';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';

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
  last = null,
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
  /** Every machine To can reach (ComposeDialog's `toMachines`). */
  machines?: readonly ToMachine[];
  /** The machine the chips open on. */
  opensOn?: string;
  /** The session the person last sent to: it leads the list while it runs. */
  last?: string | null;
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
  const items = useMemo(() => whoItems({ machines: all, chosen, query, current: start?.current ?? null, last }), [all, chosen, query, start?.current, last]);
  const startsOf = (list: readonly WhoStart[]) => list.filter((s): s is Extract<WhoStart, { type: 'start' }> => s.type === 'start');
  const notReadyOf = (list: readonly WhoStart[]) => list.filter((s): s is Extract<WhoStart, { type: 'notReady' }> => s.type === 'notReady');
  const starts = startsOf(items.starts);
  const notReady = notReadyOf(items.starts);
  // What ↓ ↑ walk: the sessions that can take a message, then the agents.
  const options = useMemo<(WhoSession | WhoStart)[]>(() => [...items.sessions.filter((s) => !s.machine.asleep), ...starts], [items]);
  // The highlight follows a row's key (the list is read again every 5 s). Null: none, until typing or an arrow key.
  const [hlKey, setHlKey] = useState<string | null>(null);
  // Where the highlight lands by itself: the first option. Words that matched no agent leave the chosen computer's
  // agents on show, never highlighted by themselves (a typo then Enter starts nothing): the first session, else none.
  const first = typing && !items.matched ? options.findIndex((o) => !('type' in o)) : options.length ? 0 : -1;
  const found = options.findIndex((o) => o.key === hlKey);
  const hl = hlKey === null ? -1 : found >= 0 ? found : first;
  const setHl = (index: number) => setHlKey(options[index]?.key ?? null);
  useLayoutEffect(() => {
    setHlKey(query === '' ? null : (options[first]?.key ?? null));
    // Only the filter, the chips and an opening move it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, open, chosen]);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const optionId = (key: string) => `ib-to-o-${uid}-${options.findIndex((o) => o.key === key)}`;
  const hlId = hl >= 0 && options[hl] ? optionId(options[hl]!.key) : undefined;
  // The filter controls the list that holds the highlight: the sessions, or the foot's agents it is on.
  const agentsId = (i: number) => `ib-to-agents-${uid}-${i}`;
  const hlGroup = hl >= 0 && options[hl] && 'type' in options[hl]! ? items.groups.findIndex((g) => g.starts.some((x) => x.key === options[hl]!.key)) : -1;
  const isOn = (key: string, item: WhoSession | WhoStart) => whoOn(key, item, selected, typing);
  // Two rows that would read the same name their folder (or computer) after the project, as the who panel's do.
  const twins = useMemo(() => whoTwins(items.sessions), [items.sessions]);
  useLayoutEffect(() => {
    if (hlId) document.getElementById(hlId)?.scrollIntoView?.({ block: 'nearest' });
  }, [hlId]);
  const pick = (option: WhoSession | WhoStart | undefined) => {
    if (!option) return;
    if (!('type' in option)) onPick(option.row.target, option.machine.machine);
    else if (option.type === 'start') onStart?.(option.start);
  };
  const onKey = (event: ReactKeyboardEvent) => {
    if (holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.length === 0) return;
      setHl(hl < 0 ? 0 : (hl + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    } else if (event.key === 'Enter') {
      // A focused row or agent button takes its own Enter; ⌘↵ there still never sends.
      if (!(event.target instanceof HTMLInputElement)) {
        if (event.metaKey || event.ctrlKey) event.preventDefault();
        return;
      }
      event.preventDefault();
      pick(hl >= 0 ? options[hl] : undefined);
    }
  };
  const hasFoot = starts.length > 0 || notReady.length > 0 || items.notice !== null;
  // "New session in harbor"; with words and another computer, "… on Laptop" (the chips are aside).
  const footCaption = (g: WhoStartGroup) => (g.project || items.named ? `${g.project ? `New session in ${g.project}` : 'New session'}${items.named ? ` on ${g.machine.name}` : ''}` : null);

  return (
    <BottomSheet open={open} onClose={onClose} title="To" host={host} attrs={{ 'data-compose-to-sheet': '' }}>
      <div className="ib-sheet-body" onKeyDown={onKey}>
        <label className="ib-sheet-filter">
          <Icon name="search" size={18} />
          <input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={hlGroup >= 0 ? agentsId(hlGroup) : `ib-to-list-${uid}`}
            aria-activedescendant={hlId}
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
        <div className="ib-sheet-list" role="listbox" id={`ib-to-list-${uid}`} aria-label="Running sessions">
          <div className="ib-sheet-cap" aria-hidden="true">
            {items.none ? 'Nothing running' : 'Running sessions'}
          </div>
          {!items.none && items.sessions.length === 0 && <div className="ib-sheet-none">{typing ? `Nothing matches “${query.trim()}”` : 'No live session matches.'}</div>}
          {items.sessions.map((s) => {
            const { target } = s.row;
            const agent = hostLabel(target.host, target.runtime);
            const time = target.started_at ? whenTime(target.started_at) : null;
            const asleep = s.machine.asleep;
            const state = asleep ? 'asleep' : busyWord(target);
            const on = isOn(s.key, s);
            const twin = twins.get(s.key);
            return (
              <SheetRow
                key={s.key}
                id={asleep ? undefined : optionId(s.key)}
                host={target.host}
                agent={target.session}
                title={target.label ? `${agent} · ${target.label}` : agent}
                detail={`${target.project.name}${twin ? ` · ${twin}` : ''}${state ? ` · ${state}` : ''}`}
                selected={on}
                highlighted={!asleep && hlKey !== null && options[hl]?.key === s.key}
                // An asleep machine's agents can't take a message now: shown, as the sidebar shows them, not picked.
                disabled={asleep}
                end={on ? <Icon name="check" size={18} className="ib-sheet-check" /> : time ? <span className="ib-cp-stend">{time}</span> : null}
                ariaLabel={`${agent}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${twin ? `, ${twin}` : ''}${time ? `, started ${time}` : ''}${state ? `, ${state}` : ''}`}
                attrs={{ 'data-compose-session': target.session, 'data-compose-project': target.project.name, 'data-compose-session-machine': s.machine.key, 'data-session-label': target.label ? '' : undefined }}
                onClick={() => pick(s)}
              />
            );
          })}
        </div>
        {hasFoot && (
          <div className="ib-to-foot" data-compose-to-foot="">
            {items.groups.length === 0 && items.notice && (
              <div className="ib-sheet-none" data-compose-start-notice="">
                {items.notice}
              </div>
            )}
            {items.groups.map((g, i) => {
              const caption = footCaption(g);
              const agents = startsOf(g.starts);
              return (
                <Fragment key={g.key}>
                  {caption && (
                    <div className="ib-sheet-cap" aria-hidden="true">
                      {caption}
                    </div>
                  )}
                  {/* The chosen computer's words: with words typed the captions can be another computer's. */}
                  {i === 0 && items.notice && !typing && (
                    <div className="ib-sheet-none" data-compose-start-notice="">
                      {items.notice}
                    </div>
                  )}
                  {agents.length > 0 && (
                    <div className="ib-to-agents" role="listbox" id={agentsId(i)} aria-label={caption ?? 'New session'}>
                      {agents.map((s) => {
                        const on = isOn(s.key, s);
                        const asleep = s.machine.asleep;
                        return (
                          <button
                            key={s.key}
                            type="button"
                            role="option"
                            id={optionId(s.key)}
                            aria-selected={on}
                            aria-label={`New ${s.start.name} session in ${s.start.project.name}${all.length > 1 ? `, on ${s.machine.name}` : ''}${asleep ? ", starts when it's back" : ''}`}
                            className={`ib-to-agent${options[hl]?.key === s.key && hlKey !== null ? ' ib-hl' : ''}`}
                            data-current={on ? '' : undefined}
                            data-compose-start={s.start.agent}
                            data-compose-start-machine={s.machine.key}
                            data-compose-start-project={s.start.project.name}
                            onClick={() => pick(s)}
                          >
                            <HostMark host={s.start.agent} />
                            <span>{s.start.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {notReadyOf(g.starts).map((n) => (
                    <div key={n.key} className="ib-to-notready" data-compose-start-missing={n.agent}>
                      {/* What is wrong on its own line, how to fix it under it (the who panel's not-ready rows). */}
                      <span className="ib-to-nrline">{n.line}</span>
                      {n.fix && (
                        <span className="ib-to-nrfix">
                          {' '}
                          <NotReadyFix fix={n.fix} />
                        </span>
                      )}
                    </div>
                  ))}
                </Fragment>
              );
            })}
          </div>
        )}
      </div>
    </BottomSheet>
  );
}
