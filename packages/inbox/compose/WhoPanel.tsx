import { useLayoutEffect, useMemo, useState } from 'react';
import { HostMark, Icon } from '../icons';
import { shortTime, whenTime } from '../format';
import { busyWord, hostLabel, type ComposeStart, type ComposeTarget } from './model';
import { ComposePanel, PanelCaption, PanelRow } from './ComposePanel';
import { panelSettle, type PanelColumn, type PanelCursor } from './panelKeys';
import { HERE, machineSub, type ToMachine } from './toMachines';
import { whoItems, whoOn, type WhoSession, type WhoStart } from './whoItems';
import { knownPlace, PlaceMark } from './PlaceMark';

/**
 * New message's who panel (approval "new-message-launcher-v3", agent menu round 5; shots who-r5-*): To's arrow turns
 * the dialog body into this picker, in the where panel's frame (ComposePanel). "Running sessions" as one flat list,
 * newest first (whoItems.ts), two lines each ("Claude Code · deploy-notes", then "harbor · Working"), the start time at
 * the right; "New session in <project>" on the right, one row per agent that can start on the computer the rail shows
 * (another computer's agents that can't start there say why, in core's words, and are never picked); the "Computer"
 * rail when another computer is linked. Nothing running there: one column, "Nothing running", "New <agent> session"
 * rows. Only To's current choice is marked (fill + check), so Enter right after opening keeps To as it was; with To
 * empty nothing is filled and Enter picks nothing. Naming a new session stays on the To line (StartName.tsx).
 * A new-session row ends with the logo of the place that computer starts that agent in (Orca, T3 Code, Rex; PlaceMark).
 * A computer's To list (ComposeDialog); a phone keeps its To sheet, and the Board's New card keeps ToPicker.
 */
export function WhoPanel({
  machines,
  selected,
  opensOn = HERE,
  current,
  last = null,
  onPick,
  onStart,
  onClose,
}: {
  machines: readonly ToMachine[];
  /** The session To names, or a start row's key (`toStartKey`). */
  selected: string | null;
  opensOn?: string;
  current: { id: string | null; root: string | null } | null;
  /** The session the person last sent to: it leads "Running sessions" while it runs. */
  last?: string | null;
  onPick: (target: ComposeTarget, machine: string | null) => void;
  onStart: (start: ComposeStart) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [rail, setRail] = useState(machines.some((m) => m.key === opensOn) ? opensOn : (machines[0]?.key ?? HERE));
  const typing = query.trim() !== '';
  const items = useMemo(() => whoItems({ machines, chosen: rail, query, current, last }), [machines, rail, query, current, last]);
  const railShown = machines.length > 1 && !typing;
  const one = items.none;
  const sessionKeys = items.sessions.map((s) => s.key);
  const startKeys = items.starts.map((s) => s.key);
  const byKey = new Map<string, WhoSession | WhoStart>([...items.sessions.map((s) => [s.key, s] as const), ...items.starts.map((s) => [s.key, s] as const)]);
  const currentOf = (keys: readonly string[]) => keys.find((key) => whoOn(key, byKey.get(key)!, selected)) ?? null;
  const unpickable = (key: string) => {
    const item = byKey.get(key);
    return !item || ('type' in item ? item.type !== 'start' : item.machine.asleep);
  };
  const columns: PanelColumn[] = [
    ...(railShown ? [{ id: 'rail', keys: machines.map((m) => m.key), current: rail }] : []),
    ...(one ? [] : [{ id: 'main', keys: sessionKeys, current: currentOf(sessionKeys), skip: unpickable }]),
    ...(startKeys.length ? [{ id: one ? 'main' : 'side', keys: startKeys, current: currentOf(startKeys), skip: unpickable }] : []),
  ];
  // Opens on To's current row (filled and checked), else on none.
  const [cursor, setCursor] = useState<PanelCursor>(() => {
    const at = columns.find((c) => c.id !== 'rail' && c.current);
    return at ? { col: at.id, key: at.current! } : { col: 'main', key: null };
  });
  const listKeys = [...sessionKeys, ...startKeys].join('\n');
  useLayoutEffect(() => {
    if (cursor.col === 'rail' || cursor.key === null) return;
    const settled = panelSettle(columns, cursor);
    if (settled.key !== cursor.key || settled.col !== cursor.col) setCursor(typing ? settled : { col: cursor.col, key: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKeys]);

  const pick = (key: string | null) => {
    const item = key ? byKey.get(key) : undefined;
    if (!item || unpickable(key!)) return;
    // To's own choice again: nothing changes (a name typed over a new session's words stays).
    if (whoOn(key!, item, selected)) return onClose();
    if ('type' in item) {
      if (item.type === 'start') onStart(item.start);
    } else onPick(item.row.target, item.machine.machine);
  };
  const onCursor = (next: PanelCursor) => {
    if (next.col === 'rail' && next.key) setRail(next.key);
    setCursor(next);
  };
  const onEnter = (at: PanelCursor) => (at.col === 'rail' ? setCursor({ col: 'main', key: null }) : pick(at.key));
  const toRail = (key: string) => {
    setRail(key);
    setCursor({ col: 'main', key: null });
  };

  return (
    <ComposePanel kind="who" placeholder="Find an agent or project" query={query} onQuery={setQuery} columns={columns} cursor={cursor} onCursor={onCursor} onEnter={onEnter} onClose={onClose} opener="[data-compose-to]" attrs={{ 'data-compose-picker': '' }}>
      {(api) => {
        const on = (col: string, key: string) => cursor.col === col && cursor.key === key;
        const startRow = (s: WhoStart, col: string) =>
          s.type === 'start' ? (
            <PanelRow
              key={s.key}
              id={api.idOf(col, s.key)}
              on={on(col, s.key)}
              current={whoOn(s.key, s, selected)}
              mark={<HostMark host={s.start.agent} />}
              title={one ? `New ${s.start.name} session` : s.start.name}
              // An asleep computer's start waits for it (today's words); else the place it starts in, as its logo.
              end={s.machine.asleep && !whoOn(s.key, s, selected) ? <span className="ib-cp-stend">starts when it's back</span> : knownPlace(s.place) ? <PlaceMark place={s.place} phone={false} /> : undefined}
              label={`New ${s.start.name} session in ${s.start.project.name}${s.machine.machine ? `, on ${s.machine.name}` : ''}${knownPlace(s.place) ? `, starts in ${knownPlace(s.place)!.name}` : ''}`}
              attrs={{ 'data-compose-start': s.start.agent, 'data-compose-start-machine': s.machine.key, 'data-compose-start-project': s.start.project.name }}
              onHover={() => api.hover(col, s.key)}
              onPick={() => pick(s.key)}
            />
          ) : (
            <PanelRow
              key={s.key}
              id={api.idOf(col, s.key)}
              on={false}
              disabled
              mark={<HostMark host={s.agent} />}
              title={s.line}
              sub={s.fix ? s.fix.replace(/`/g, '') : undefined}
              label={s.line}
              description={s.fix ? s.fix.replace(/`/g, '') : undefined}
              className="ib-pnl-wrap"
              attrs={{ 'data-compose-start-missing': s.agent }}
              onHover={() => {}}
              onPick={() => {}}
            />
          );
        const startList = (col: string) => (
          <div className={`ib-pnl-col ${one ? 'ib-pnl-main' : 'ib-pnl-side'}`} role="listbox" id={api.listId(col)} aria-label={one ? 'Nothing running' : `New session in ${items.project ?? ''}`}>
            <PanelCaption><span className="ib-pnl-cut">{one ? 'Nothing running' : `New session in ${items.project ?? ''}`}</span></PanelCaption>
            {items.notice && <div className="ib-pnl-note" data-compose-start-notice="">{items.notice}</div>}
            {items.starts.map((s) => startRow(s, col))}
          </div>
        );
        return (
          <>
            {railShown && (
              <div className="ib-pnl-col ib-pnl-rail" role="listbox" id={api.listId('rail')} aria-label="Computer">
                <PanelCaption>Computer</PanelCaption>
                {machines.map((m) => (
                  <PanelRow key={m.key} id={api.idOf('rail', m.key)} on={m.key === rail} mark={<Icon name={m.asleep ? 'moon' : 'laptop'} size={16} />} title={m.name} sub={<span className="ib-pnl-cut">{m.self ? 'this computer' : machineSub(m)}</span>} label={`${m.name}, ${m.self ? 'this computer' : machineSub(m)}`} attrs={{ 'data-compose-rail': m.key }} onHover={() => {}} onPick={() => toRail(m.key)} />
                ))}
              </div>
            )}
            {!one && (
              <div className="ib-pnl-col ib-pnl-main" role="listbox" id={api.listId('main')} aria-label="Running sessions">
                <PanelCaption>Running sessions</PanelCaption>
                {items.sessions.length === 0 && <div className="ib-pnl-note">{typing ? `Nothing matches “${query.trim()}”` : 'Nothing running'}</div>}
                {items.sessions.map((s) => {
                  const { target } = s.row;
                  const name = hostLabel(target.host, target.runtime);
                  const state = s.machine.asleep ? 'asleep' : busyWord(target);
                  return (
                    <PanelRow
                      key={s.key}
                      id={api.idOf('main', s.key)}
                      on={on('main', s.key)}
                      current={whoOn(s.key, s, selected)}
                      disabled={s.machine.asleep}
                      mark={<HostMark host={target.host} agent={target.session} />}
                      title={target.label ? <>{name}<span className="ib-pnl-dot"> · </span>{target.label}</> : name}
                      sub={<><span className="ib-pnl-cut">{target.project.name}</span>{state && <span className="ib-pnl-keep"> · {state}</span>}</>}
                      end={shortTime(target.started_at)}
                      label={`${name}${target.label ? `, ${target.label},` : ''} in ${target.project.name}${target.place ? `, ${target.place.line}` : `, started ${whenTime(target.started_at)}`}${state ? `, ${state}` : ''}`}
                      attrs={{ 'data-compose-session': target.session, 'data-compose-project': target.project.name, 'data-compose-session-machine': s.machine.key }}
                      onHover={() => api.hover('main', s.key)}
                      onPick={() => pick(s.key)}
                    />
                  );
                })}
              </div>
            )}
            {(startKeys.length > 0 || items.notice) && startList(one ? 'main' : 'side')}
          </>
        );
      }}
    </ComposePanel>
  );
}
