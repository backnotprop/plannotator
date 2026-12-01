import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { inboxPermissionCodeSpans } from '@plannotator/core/inbox-permission';
import { HostMark, Icon } from '../icons';
import { shortTime, tildePath, whenTime } from '../format';
import { Tip } from '../components/Tip';
import { busyWord, hostLabel, type ComposeStart, type ComposeTarget } from './model';
import { ComposePanel, PanelCaption, PanelRow } from './ComposePanel';
import { panelSettle, type PanelColumn, type PanelCursor } from './panelKeys';
import { HERE, machineSub, type ToMachine } from './toMachines';
import { whoItems, whoOn, whoTwins, type WhoItems, type WhoSession, type WhoStart, type WhoStartGroup } from './whoItems';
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
 * A running session that lives in Rex shows Rex's logo before its project, Rex's own line as the tooltip; two rows that
 * would read the same name their folder (or computer); a cut title shows whole in a tooltip.
 * Words in the filter: the first row that can be picked is highlighted (type, then Enter), new-session rows come from
 * every computer the words match, one caption per computer and project, naming the computer while the rail is aside.
 * An agent that can't start: beside the running sessions its reason and help sit under the columns, across the panel,
 * so core's help reads in two or three lines rather than six in the narrow column (the phone sheet's foot has them the
 * same way); in the one "Nothing running" column, which is wide, they stay in it. Their commands read as code.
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
  // Beside the running sessions, the agents that can't start leave the narrow column for the panel's foot.
  const notReady = one ? [] : items.starts.filter((s): s is Extract<WhoStart, { type: 'notReady' }> => s.type === 'notReady');
  const startKeys = items.starts.filter((s) => one || s.type === 'start').map((s) => s.key);
  const startGroups = one ? items.groups : items.groups.map((g) => ({ ...g, starts: g.starts.filter((s) => s.type === 'start') })).filter((g) => g.starts.length > 0);
  const byKey = new Map<string, WhoSession | WhoStart>([...items.sessions.map((s) => [s.key, s] as const), ...items.starts.map((s) => [s.key, s] as const)]);
  const isOn = (key: string, item: WhoSession | WhoStart) => whoOn(key, item, selected, typing);
  const currentOf = (keys: readonly string[]) => keys.find((key) => isOn(key, byKey.get(key)!)) ?? null;
  const twins = useMemo(() => whoTwins(items.sessions), [items.sessions]);
  // Every computer's new-session column, browsing: the column is as wide as the widest of them, so it keeps one width
  // while the panel is open and picking another computer never reflows the running sessions' titles.
  const sizeAll = useMemo(() => machines.map((m) => whoItems({ machines, chosen: m.key, query: '', current, last })), [machines, current, last]);
  const many = machines.length > 1;
  // The not-ready strip describes the new-session list, so a screen reader hears why an agent isn't there.
  const notReadyId = `ib-who-nr-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const unpickable = (key: string) => {
    const item = byKey.get(key);
    return !item || ('type' in item ? item.type !== 'start' : item.machine.asleep);
  };
  const columns: PanelColumn[] = [
    ...(railShown ? [{ id: 'rail', keys: machines.map((m) => m.key), current: rail }] : []),
    ...(one ? [] : [{ id: 'main', keys: sessionKeys, current: currentOf(sessionKeys), skip: unpickable }]),
    ...(startKeys.length ? [{ id: one ? 'main' : 'side', keys: startKeys, current: currentOf(startKeys), skip: unpickable }] : []),
  ];
  // Without words: To's current row (filled and checked), else none. With words: the first row that can be picked, so
  // typing then Enter picks it (main's To picker did; "codex" then Enter). Words that matched no new-session row leave
  // the chosen computer's column on show, never highlighted by itself: a typo then Enter starts nothing.
  const restCursor = (): PanelCursor => {
    const at = columns.find((c) => c.id !== 'rail' && c.current);
    return at ? { col: at.id, key: at.current! } : { col: 'main', key: null };
  };
  const firstCursor = (): PanelCursor => {
    for (const c of columns) {
      const key = c.id === 'rail' || (c.id === 'side' && !items.matched) ? undefined : c.keys.find((k) => !c.skip?.(k));
      if (key) return { col: c.id, key };
    }
    return { col: 'main', key: null };
  };
  const [cursor, setCursor] = useState<PanelCursor>(restCursor);
  const listKeys = [...sessionKeys, ...startKeys].join('\n');
  const queryWas = useRef(query);
  useLayoutEffect(() => {
    // New words move the highlight to the first row; no words, back to To's row.
    if (queryWas.current !== query) {
      queryWas.current = query;
      setCursor(typing ? firstCursor() : restCursor());
      return;
    }
    // The list read again: the highlight stays on its row while the row is there.
    if (cursor.col === 'rail') return;
    if (cursor.key === null) {
      if (typing) setCursor(firstCursor());
      return;
    }
    const settled = panelSettle(columns, cursor);
    // With words, a row that went with none left in its column moves the highlight to the first row (as typing does).
    if (settled.key !== cursor.key || settled.col !== cursor.col) setCursor(typing ? (settled.key === null ? firstCursor() : settled) : { col: cursor.col, key: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKeys, query]);

  const pick = (key: string | null) => {
    const item = key ? byKey.get(key) : undefined;
    if (!item || unpickable(key!)) return;
    // To's own choice again: nothing changes (a name typed over a new session's words stays).
    if (isOn(key!, item)) return onClose();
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
    <ComposePanel
      kind="who"
      placeholder="Find an agent or project"
      query={query}
      onQuery={setQuery}
      columns={columns}
      cursor={cursor}
      onCursor={onCursor}
      onEnter={onEnter}
      onClose={onClose}
      opener="[data-compose-to]"
      attrs={{ 'data-compose-picker': '' }}
      foot={notReady.length > 0 ? <NotReadyRows id={notReadyId} rows={notReady} /> : undefined}
    >
      {(api) => {
        const on = (col: string, key: string) => cursor.col === col && cursor.key === key;
        const startRow = (s: WhoStart, col: string) =>
          s.type === 'start' ? (
            <PanelRow
              key={s.key}
              id={api.idOf(col, s.key)}
              on={on(col, s.key)}
              current={isOn(s.key, s)}
              mark={<HostMark host={s.start.agent} />}
              title={one ? `New ${s.start.name} session` : s.start.name}
              // An asleep computer's start waits for it (today's words); else the place it starts in, as its logo.
              end={s.machine.asleep && !isOn(s.key, s) ? <span className="ib-cp-stend">starts when it's back</span> : knownPlace(s.place) ? <PlaceMark place={s.place} phone={false} /> : undefined}
              // With another computer linked, every row names its computer, this one's too.
              label={`New ${s.start.name} session in ${s.start.project.name}${many ? `, on ${s.machine.name}` : ''}${knownPlace(s.place) ? `, starts in ${knownPlace(s.place)!.name}` : ''}`}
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
              sub={s.fix ? <NotReadyFix fix={s.fix} /> : undefined}
              label={s.line}
              description={s.fix ? s.fix.replace(/`/g, '') : undefined}
              className="ib-pnl-wrap"
              attrs={{ 'data-compose-start-missing': s.agent }}
              onHover={() => {}}
              onPick={() => {}}
            />
          );
        // "New session in harbor"; with words and another computer, "… on Laptop" (the rail is aside). It wraps to a
        // second line rather than cut: the project and its computer move down whole, together; only a project too long
        // for the column ends in "…", its name whole in the tooltip.
        const captionWords = (g: WhoStartGroup | undefined) => (g?.project ? `New session in ${g.project}` : 'New session');
        const caption = (g: WhoStartGroup | undefined) => {
          const on = items.named && g ? g.machine.name : null;
          return (
            <PanelCaption wrap>
              <span data-compose-cap-words="">{g?.project ? 'New session in' : 'New session'}</span>
              {(g?.project || on) && (
                <>
                  {' '}
                  <span className="ib-pnl-capend">
                    {g?.project && (
                      <Tip content={g.project} cut side="bottom">
                        <span className="ib-pnl-cut" data-compose-cap-project="">
                          {g.project}
                        </span>
                      </Tip>
                    )}
                    {on && (
                      <span className="ib-pnl-keep" data-compose-cap-machine="">
                        {g?.project ? ' on ' : 'on '}
                        {on}
                      </span>
                    )}
                  </span>
                </>
              )}
            </PanelCaption>
          );
        };
        const groupName = (g: WhoStartGroup | undefined) => `${captionWords(g)}${items.named && g ? ` on ${g.machine.name}` : ''}`;
        const startList = (col: string) => (
          <div className={`ib-pnl-col ${one ? 'ib-pnl-main' : 'ib-pnl-side'}`} role="listbox" id={api.listId(col)} aria-label={one ? 'Nothing running' : startGroups.length > 1 ? 'New session' : groupName(startGroups[0])} aria-describedby={notReady.length > 0 ? notReadyId : undefined}>
            {one ? (
              <PanelCaption>
                <span className="ib-pnl-cut">Nothing running</span>
              </PanelCaption>
            ) : (
              caption(startGroups[0])
            )}
            {/* The rail computer's words: with words typed the captions can be another computer's, so not there. */}
            {items.notice && (!typing || items.groups.length === 0) && (
              <div className="ib-pnl-note" data-compose-start-notice="">
                {items.notice}
              </div>
            )}
            {startGroups.map((g, i) => (
              <Fragment key={g.key}>
                {i > 0 && !one && caption(g)}
                {g.starts.map((s) => startRow(s, col))}
              </Fragment>
            ))}
            {!one && <SideSizer all={sizeAll} />}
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
                {items.sessions.length === 0 && <div className="ib-pnl-note">{typing ? `Nothing matches “${query.trim()}”` : 'No live session matches.'}</div>}
                {items.sessions.map((s) => {
                  const { target } = s.row;
                  const name = hostLabel(target.host, target.runtime);
                  const state = s.machine.asleep ? 'asleep' : busyWord(target);
                  const folder = tildePath(target.project.root, s.machine.home);
                  const twin = twins.get(s.key);
                  // Where it lives (Rex, as Rex names it now): its logo before the project, Rex's own line the tooltip.
                  const place = target.place && knownPlace(target.place.kind);
                  return (
                    <PanelRow
                      key={s.key}
                      id={api.idOf('main', s.key)}
                      on={on('main', s.key)}
                      current={isOn(s.key, s)}
                      disabled={s.machine.asleep}
                      mark={<HostMark host={target.host} agent={target.session} />}
                      title={target.label ? <>{name}<span className="ib-pnl-dot"> · </span>{target.label}</> : name}
                      titleTip={target.label ? `${name} · ${target.label}` : undefined}
                      sub={
                        <>
                          {place && (
                            <Tip content={target.place!.line} side="bottom">
                              <span className="ib-pnl-place" data-compose-session-place={target.place!.kind}>
                                {place.logo()}
                              </span>
                            </Tip>
                          )}
                          <span className="ib-pnl-cut">{target.project.name}</span>
                          {/* Another row would read the same: its folder (or computer) tells them apart. */}
                          {twin && (
                            <Tip content={twin === s.machine.name ? null : folder} side="bottom">
                              <span className="ib-pnl-twin" data-compose-session-twin="">
                                {' · '}
                                {twin}
                              </span>
                            </Tip>
                          )}
                          {state && <span className="ib-pnl-keep"> · {state}</span>}
                        </>
                      }
                      end={shortTime(target.started_at)}
                      label={`${name}${target.label ? `, ${target.label},` : ''} in ${target.project.name}, ${folder}${many && typing ? `, on ${s.machine.name}` : ''}${target.place ? `, ${target.place.line}` : ''}, started ${whenTime(target.started_at)}${state ? `, ${state}` : ''}`}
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

/**
 * The new-session column's width, never seen: every computer's captions, notice and new-session rows as the column
 * draws them, in no height. The column's `max-content` width is then the widest computer's, whichever one the rail shows.
 */
function SideSizer({ all }: { all: readonly WhoItems[] }) {
  return (
    <div className="ib-pnl-sizer" aria-hidden="true" data-compose-who-sizer="">
      {all.map((items, i) => (
        <Fragment key={i}>
          {items.notice && <div className="ib-pnl-note">{items.notice}</div>}
          {items.groups.map((g) => (
            <Fragment key={g.key}>
              <div className="ib-pnl-cap ib-pnl-capwrap">
                <span>{g.project ? 'New session in' : 'New session'}</span>
                {g.project && (
                  <>
                    {' '}
                    <span className="ib-pnl-capend">
                      <span className="ib-pnl-cut">{g.project}</span>
                    </span>
                  </>
                )}
              </div>
              {g.starts.map((s) =>
                s.type === 'start' ? (
                  <div key={s.key} className="ib-pnl-row">
                    <span className="ib-pnl-mark">
                      <HostMark host={s.start.agent} />
                    </span>
                    <span className="ib-pnl-text">
                      <span className="ib-pnl-title">{s.start.name}</span>
                    </span>
                    {s.machine.asleep ? (
                      <span className="ib-pnl-end">
                        <span className="ib-cp-stend">starts when it's back</span>
                      </span>
                    ) : knownPlace(s.place) ? (
                      <span className="ib-pnl-end">
                        <PlaceMark place={s.place} phone={false} />
                      </span>
                    ) : null}
                    <span className="ib-cp-check" />
                  </div>
                ) : null,
              )}
            </Fragment>
          ))}
        </Fragment>
      ))}
    </div>
  );
}

/** Core's help for an agent that can't start, its commands (`codex login`) as code, as the folder menu's notice has them. */
export function NotReadyFix({ fix }: { fix: string }) {
  return (
    <>
      {inboxPermissionCodeSpans(fix).map((part, i) => (part.code ? <code key={i}>{part.text}</code> : <Fragment key={i}>{part.text}</Fragment>))}
    </>
  );
}

/**
 * The agents that can't start, under the who panel's columns: the agent's faded mark, what is wrong, how to fix it under
 * it. Words to read, never a row to pick, so not options of a list.
 */
function NotReadyRows({ id, rows }: { id: string; rows: readonly Extract<WhoStart, { type: 'notReady' }>[] }) {
  return (
    <div className="ib-pnl-nrs" id={id} data-compose-not-ready="">
      {rows.map((n) => (
        <div key={n.key} className="ib-pnl-nr" data-compose-start-missing={n.agent}>
          <span className="ib-pnl-mark" aria-hidden="true">
            <HostMark host={n.agent} />
          </span>
          <span className="ib-pnl-nrtext">
            <span className="ib-pnl-nrline">{n.line}</span>
            {n.fix && (
              <span className="ib-pnl-nrfix">
                <NotReadyFix fix={n.fix} />
              </span>
            )}
          </span>
        </div>
      ))}
    </div>
  );
}
