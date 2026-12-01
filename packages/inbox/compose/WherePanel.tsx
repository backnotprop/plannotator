import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { tildePath } from '../format';
import { FolderPath } from './ToPicker';
import { SCRATCH_PICK } from './model';
import { HomeFolderBrowser } from './HomeFolderBrowser';
import { drivePathOf, placeOf, unpluggedDrive } from './homeFolders';
import { machineSub } from './toMachines';
import { ComposePanel, PanelCaption, PanelRow, usePressOutside, type PanelApi } from './ComposePanel';
import { FolderNotice } from './FolderNotice';
import { panelSettle, type PanelColumn, type PanelCursor } from './panelKeys';
import { CLONE_OTHER_PICK, CLONE_PICK, drivePick, OTHER_PICK, rowKey, untrustedHint, useFolderMenu, type FolderMenuProps, type FolderRow, type ShownGroup } from './useFolderMenu';

/**
 * New message's where panel (approval `.product/approved/new-message-launcher-v3/`, V3 · Panel; shots v3-project,
 * v3-machine, v3-clone, v3-long): the "in <project>" chip on the To line turns the dialog body into this picker.
 * The filter across the top ("Find a project or paste a git URL"), the projects as big two-line rows (name, and its
 * path under it), the one To names carrying the check; a computer rail on the left once another computer is linked
 * ("Studio / this computer", "Laptop / 2 running"), whose choice the list shows; "New scratch folder" (with the folder
 * a Send would make) and "Another folder…" in the foot, for the computer the rail shows. Last-active times are not
 * shown: they need server data the launch block does not carry yet (out of scope in the approval).
 *
 * Every rule is the folder menu's (useFolderMenu.ts): the filter finds by name, path or a computer's name, and while
 * it has words the list spans every computer under its name, as the menu's groups did; a git URL gives each computer's
 * clone rows; a path keeps the projects under it and "Another folder…" opens there; picking "Another folder…" or a
 * drive turns the panel into that computer's folder browser in place. The rows keep the menu's names and data
 * attributes, so what reads or drives one reads or drives the other.
 *
 * `side` is the seam for a column at the right (Herdr's spaces, once Herdr is on main): its column joins the keys'
 * walk (→ from the list) and its rows are drawn by the caller.
 */
export function WherePanel(props: FolderMenuProps & { side?: { column: PanelColumn; onEnter: (key: string) => void; render: (api: PanelApi) => ReactNode } | null }) {
  const { selected, selectedMachine = null, home, phone, onClose, agentName = null, clonePicked = null, machines, side = null } = props;
  const opener = '[data-compose-folder]';
  // The computer the rail shows: the one To's project is on, else this computer.
  const [rail, setRail] = useState<string | null>(clonePicked?.machine ?? selectedMachine);
  const [col, setCol] = useState<'rail' | 'main' | 'side'>('main');
  const arrange = (shown: readonly ShownGroup[], words: string) => whereRows(shown, rail, !!props.groups && words.trim() === '' ? 'rail' : !!props.groups ? 'all' : 'one');
  const menu = useFolderMenu(props, arrange);
  const { query, setQuery, grouped, all, browser, browserKey, git, repo, repoShown, gitLine, checking, shown, rows, unpickable, hlId, setHlId, choose, copy, copied } = menu;
  const railKey = (machine: string | null) => machine ?? 'self';
  const railShown = grouped && !browser;
  const typing = query.trim() !== '';
  // With no words, the list is the rail's computer; with words, every computer's finds, each under its name.
  const listed = !grouped || typing ? shown : shown.filter((g) => g.group.machine === rail);
  const footGroup = shown.find((g) => g.group.machine === (grouped ? rail : null)) ?? (grouped ? null : (shown[0] ?? null));
  const footRows = rows.filter((row) => (row.kind === 'scratch' || row.kind === 'other') && row.group === footGroup?.group);
  const listRows = rows.filter((row) => !footRows.includes(row));
  const mainKeys = useMemo(() => [...listRows, ...footRows].map((row) => row.key), [listRows.map((r) => r.key).join('\n'), footRows.map((r) => r.key).join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const byKey = new Map(rows.map((row) => [row.key, row] as const));
  const current = clonePicked && query ? rowKey(clonePicked.machine, CLONE_PICK) : selected ? rowKey(selectedMachine, selected) : null;
  const columns: PanelColumn[] = [
    ...(railShown ? [{ id: 'rail', keys: all.map((g) => railKey(g.machine)), current: railKey(rail) }] : []),
    { id: 'main', keys: mainKeys, current, skip: (key: string) => unpickable(byKey.get(key)) },
    ...(side ? [side.column] : []),
  ];
  const cursor: PanelCursor = col === 'rail' && railShown ? { col: 'rail', key: railKey(rail) } : col === 'side' && side ? { col: 'side', key: hlId } : { col: 'main', key: hlId };
  // The rail moved, or the filter changed what is listed: the keys stay on a row that is there.
  useLayoutEffect(() => {
    if (col !== 'main') return;
    // From the highlight as it is now (the menu's own effect may have just moved it, in this same commit). A URL back
    // from the folder field asks for a computer's clone row before its check has drawn it (B5): kept.
    setHlId((was) => (repo && all.some((g) => rowKey(g.machine, CLONE_PICK) === was) ? was : panelSettle(columns, { col: 'main', key: was }).key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainKeys, col]);
  const toRail = (machine: string | null) => {
    setRail(machine);
    // A computer picked while words find across all of them: its own projects again.
    if (typing && !repo) setQuery('');
  };
  const onCursor = (next: PanelCursor) => {
    if (next.col === 'rail') {
      const group = all.find((g) => railKey(g.machine) === next.key);
      if (group) toRail(group.machine);
      setCol('rail');
      return;
    }
    setCol(next.col === 'side' ? 'side' : 'main');
    setHlId(next.key);
  };
  const onEnter = (at: PanelCursor) => {
    if (at.col === 'rail') return setCol('main');
    if (at.col === 'side') return at.key && side?.onEnter(at.key);
    const row = at.key ? byKey.get(at.key) : undefined;
    if (row) choose(row);
  };

  const browserRef = useRef<HTMLDivElement>(null);
  usePressOutside(browserRef, opener, onClose);
  if (browser && menu.other) {
    // "Another folder…" or a drive: that computer's folder browser takes the panel; its own keys and its own way back.
    return (
      <div
        ref={browserRef}
        className="ib-pnl ib-pnl-browse"
        data-compose-panel="where"
        data-compose-folders=""
        data-other-folder={menu.other.machine ?? 'self'}
        // ⌘↵ on one of its buttons is never compose's Send either: the message is hidden.
        onKeyDown={(event) => event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.preventDefault()}
      >
        <HomeFolderBrowser key={browserKey} {...browser} inPanel />
      </div>
    );
  }

  const homeOf = (machine: string | null) => (grouped ? (all.find((g) => g.machine === machine)?.home ?? null) : home);
  const onName = (machine: string | null) => {
    const group = all.find((g) => g.machine === machine);
    return grouped && group ? `${group.name}${group.quiet ? `, ${group.quiet}` : ''}` : null;
  };
  const projectRow = (row: Extract<FolderRow, { kind: 'project' }>, api: PanelApi) => {
    const { project, group } = row;
    const folder = tildePath(project.root, homeOf(group.machine));
    const last = grouped && project.id === group.last;
    const on = onName(group.machine);
    const unplugged = project.exists ? null : unpluggedDrive(project.root, group.drives);
    const slowDrive = project.exists && project.slow ? (placeOf(project.root, group.drives ?? [])?.name ?? null) : null;
    return (
      <PanelRow
        key={row.key}
        id={api.idOf('main', row.key)}
        on={cursor.col === 'main' && cursor.key === row.key}
        current={project.id === selected && group.machine === selectedMachine}
        disabled={!!unplugged}
        mark={<Icon name="folder" size={16} />}
        title={
          project.exists ? (
            <>
              {project.name}
              {last && <span className="ib-cp-trust"> · you started it here last</span>}
              {slowDrive && <span className="ib-cp-trust"> · {slowDrive} isn't responding</span>}
            </>
          ) : (
            <>
              <s>{project.name}</s>
              {unplugged && <span className="ib-cp-trust"> · {unplugged} isn't connected</span>}
            </>
          )
        }
        sub={unplugged ? 'Connect it to start here' : <FolderPath path={folder} drive={drivePathOf(project.root, group.drives)} />}
        label={`${project.name}${last ? ', you started it here last' : ''}, ${folder}${on ? `, on ${on}` : ''}${unplugged ? `, ${unplugged} isn't connected. Connect it to start here.` : project.exists ? (slowDrive ? `, ${slowDrive} isn't responding` : '') : ', not there any more'}`}
        attrs={{ 'data-compose-folder-option': project.id, 'data-compose-folder-machine': group.machine ?? undefined, 'data-missing': project.exists ? undefined : '' }}
        onHover={() => api.hover('main', row.key)}
        onPick={() => choose(row)}
      />
    );
  };
  const placeRow = (row: FolderRow, api: PanelApi) => {
    if (row.kind === 'project') return projectRow(row, api);
    const on = cursor.col === 'main' && cursor.key === row.key;
    const base = { key: row.key, id: api.idOf('main', row.key), on, onHover: () => api.hover('main', row.key), onPick: () => choose(row) };
    const machineName = grouped ? row.group.name : null;
    if (row.kind === 'drive') {
      const { drive } = row;
      return <PanelRow {...base} mark={<Icon name={drive.network ? 'globe' : 'drive'} size={16} />} title={<>{drive.name}…{drive.network && <span className="ib-cp-trust"> · network drive</span>}</>} sub={<FolderPath path={drive.path} />} label={`${drive.name}${drive.network ? ', network drive' : ''}, ${drive.path}${onName(row.group.machine) ? `, on ${onName(row.group.machine)}` : ''}`} attrs={{ 'data-compose-folder-drive': drive.path }} />;
    }
    if (row.kind === 'clone') {
      const c = row.clone;
      const r = repo!;
      const place = `${c.path}${r.branch ? ` · ${r.branch}` : ''}`;
      const picked = !!clonePicked && clonePicked.machine === row.group.machine && clonePicked.folder === c.path;
      const cant = `${machineName ?? 'This computer'} can't sign in to ${r.host}`;
      const label = c.already
        ? `Start in ${c.name}, ${c.path}, already cloned${machineName ? `, on ${machineName}` : ''}`
        : c.cantSignIn
          ? `Clone ${r.slug}${machineName ? ` on ${machineName}` : ''}. ${cant}.`
          : `Clone ${r.slug} and start, into ${c.path}${r.branch ? `, branch ${r.branch}` : ''}${machineName ? `, on ${machineName}` : ''}${c.taken ? `. ${c.taken} is another folder` : ''}${picked ? ', chosen' : ''}`;
      const title = c.already ? (
        <>
          Start in <b>{c.name}</b>
          <span className="ib-cp-trust"> · already cloned</span>
        </>
      ) : c.cantSignIn ? (
        <>Clone {r.repo}</>
      ) : (
        <>
          Clone <b>{r.repo}</b> and start
        </>
      );
      return <PanelRow {...base} current={picked} className={c.cantSignIn ? 'ib-cp-clone-cant' : undefined} mark={<Icon name={c.already ? 'check' : c.cantSignIn ? 'warn' : 'gitBranch'} size={16} />} title={title} sub={c.cantSignIn ? cant : place} label={label} attrs={{ 'data-compose-folder-clone': row.group.machine ?? 'self', 'data-clone-path': c.path, 'data-clone-already': c.already ? '' : undefined, 'data-clone-cant': c.cantSignIn ? '' : undefined }} />;
    }
    if (row.kind === 'cloneOther') {
      return <PanelRow {...base} mark={<Icon name="folder" size={16} />} title="Clone into another folder…" label={machineName ? `Clone into another folder on ${machineName}` : 'Clone into another folder'} attrs={{ 'data-compose-folder-clone-other': row.group.machine ?? 'self' }} />;
    }
    // Another computer's scratch or "Another folder…" while words find across computers: under its own name.
    return footItem(row, api);
  };
  const footItem = (row: FolderRow, api: PanelApi) => {
    const on = cursor.col === 'main' && cursor.key === row.key;
    const common = { id: api.idOf('main', row.key), role: 'option', 'aria-selected': on, className: `ib-pnl-act${on ? ' ib-hl' : ''}`, onPointerMove: () => !on && api.hover('main', row.key), onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(), onClick: () => choose(row) };
    const on2 = onName(row.group.machine);
    if (row.kind === 'scratch') {
      const s = row.scratch;
      const head = (
        <>
          <span>
            New scratch folder
            {!s.trusted && <span className="ib-cp-trust"> · trust it once</span>}
          </span>
          <span className="ib-pnl-dim">{s.trusted ? s.folder : s.root}</span>
        </>
      );
      // Not trusted yet: why, on a quieter second line of the same item (one item, two lines; no extra row).
      return (
        <div key={row.key} {...common} className={`${common.className}${s.trusted ? '' : ' ib-pnl-act2'}`} aria-label={`${s.trusted ? `New scratch folder, ${s.folder}` : `New scratch folder in ${s.root}. ${untrustedHint(s)}`}${on2 ? `, on ${on2}` : ''}`} data-compose-folder-option={SCRATCH_PICK} data-compose-folder-machine={row.group.machine ?? undefined} data-untrusted={s.trusted ? undefined : ''} data-current={selected === SCRATCH_PICK && row.group.machine === selectedMachine ? '' : undefined}>
          <Icon name="folderPlus" size={15} />
          {s.trusted ? (
            head
          ) : (
            <span className="ib-pnl-act-lines">
              <span className="ib-pnl-act-line">{head}</span>
              <span className="ib-pnl-act-hint" aria-hidden="true" data-compose-scratch-hint="">
                {untrustedHint(s)}
              </span>
            </span>
          )}
          {selected === SCRATCH_PICK && row.group.machine === selectedMachine && <Icon name="check" size={15} className="ib-cp-check" />}
        </div>
      );
    }
    if (row.kind !== 'other') return null;
    const path = shown.find((g) => g.group === row.group)?.path ?? null;
    // The rail says which computer, so the foot's words drop "on <computer>"; while words list every computer, they keep it.
    const words = grouped && row.group !== footGroup?.group ? `Another folder on ${row.group.name}…` : 'Another folder…';
    return (
      <div key={row.key} {...common} aria-label={`${words.replace(/…$/, '')}${grouped && words === 'Another folder…' ? ` on ${row.group.name}` : ''}${path ? `, ${path}` : ''}`} data-compose-folder-other={row.group.machine ?? 'self'}>
        <Icon name="folder" size={15} />
        <span dir="auto">{words}</span>
        {path && <span className="ib-pnl-dim">{path}</span>}
      </div>
    );
  };

  const footIds = (api: PanelApi) => footRows.map((row) => api.idOf('main', row.key)).join(' ') || undefined;
  return (
    <ComposePanel
      kind="where"
      placeholder={props.onClone ? 'Find a project or paste a git URL' : 'Find a project'}
      query={query}
      onQuery={setQuery}
      onPaste={menu.onPaste}
      columns={columns}
      cursor={cursor}
      onCursor={onCursor}
      onEnter={onEnter}
      onClose={onClose}
      opener={opener}
      phone={phone}
      attrs={{ 'data-compose-folders': '', 'data-grouped': grouped ? '' : undefined }}
      // The foot's items are options of the projects' listbox (its `aria-owns`), drawn as one quiet row.
      foot={footRows.length > 0 ? (api: PanelApi) => footRows.map((row) => footItem(row, api)) : null}
    >
      {(api) => (
        <>
          {railShown && (
            <div className="ib-pnl-col ib-pnl-rail" role="listbox" id={api.listId('rail')} aria-label="Computer">
              <PanelCaption>Computer</PanelCaption>
              {all.map((group) => {
                const m = machines?.find((x) => x.machine === group.machine);
                const sub = m ? (m.self ? 'this computer' : machineSub(m)) : group.quiet;
                return (
                  <PanelRow
                    key={railKey(group.machine)}
                    id={api.idOf('rail', railKey(group.machine))}
                    on={group.machine === rail}
                    mark={<Icon name={group.asleep ? 'moon' : 'laptop'} size={16} />}
                    title={group.name}
                    sub={sub}
                    label={`${group.name}${sub ? `, ${sub}` : ''}`}
                    attrs={{ 'data-compose-rail': railKey(group.machine) }}
                    onHover={() => {}}
                    onPick={() => {
                      toRail(group.machine);
                      setCol('main');
                    }}
                  />
                );
              })}
            </div>
          )}
          <div className="ib-pnl-col ib-pnl-main" role="listbox" id={api.listId('main')} aria-label="Projects" aria-owns={footIds(api)}>
            {listRows.length === 0 && !listed.some((g) => g.notice) && !git && <div className="ib-pnl-note">No project matches.</div>}
            {listed.map((g, gi) => {
              const groupRows = listRows.filter((row) => row.group === g.group);
              return (
                <Fragment key={g.group.machine ?? ''}>
                  {grouped && typing && (groupRows.length > 0 || g.notice) && (
                    <div data-compose-folder-group={g.group.machine ?? 'self'}>
                      <PanelCaption>
                        <b dir="auto">{g.group.name}</b>
                        {g.group.quiet ? ` · ${g.group.quiet}` : ''}
                      </PanelCaption>
                    </div>
                  )}
                  {g.notice && <FolderNotice notice={g.notice} group={g.group} id={`${api.listId('main')}-${gi}`} copied={copied === (g.group.machine ?? '')} onCopy={(command) => void copy(command, g.group.machine ?? '')} />}
                  {groupRows.map((row) => placeRow(row, api))}
                </Fragment>
              );
            })}
            {checking && (
              <div className="ib-pnl-note ib-cp-checking" role="status" data-compose-clone-note="checking">
                <span className="ib-run-spin" aria-hidden="true" />
                {checking}
              </div>
            )}
            {gitLine && (
              <div className="ib-pnl-note" role="status" data-compose-clone-note="line">
                {gitLine}
              </div>
            )}
            {repoShown && rows.some((row) => row.kind === 'clone') && (
              <div className="ib-pnl-note" data-compose-clone-explain="">
                Cloned with that machine's own git sign-in, into the folder where its other projects live.{agentName ? ` ${agentName} starts when the clone is done.` : ''}
              </div>
            )}
          </div>
          {side?.render(api)}
        </>
      )}
    </ComposePanel>
  );
}

/**
 * The where panel's walk, in the order it draws: the listed rows, then the foot's scratch and "Another folder…" (the
 * rail's computer's). `rail`: one computer's rows (the rail's, no words); `all`: every computer's (words in the
 * filter), the others' places in the list under their names; `one`: no linked computer.
 */
function whereRows(shown: readonly ShownGroup[], rail: string | null, list: 'rail' | 'all' | 'one'): FolderRow[] {
  const rows: FolderRow[] = [];
  const foot: FolderRow[] = [];
  for (const g of shown) {
    const machine = g.group.machine;
    if (list === 'rail' && machine !== rail) continue;
    for (const project of g.projects) rows.push({ key: rowKey(machine, project.id), kind: 'project', project, group: g.group });
    for (const drive of g.drives) rows.push({ key: rowKey(machine, drivePick(drive)), kind: 'drive', drive, group: g.group });
    if (g.clone) rows.push({ key: rowKey(machine, CLONE_PICK), kind: 'clone', clone: g.clone, group: g.group });
    if (g.cloneOther) rows.push({ key: rowKey(machine, CLONE_OTHER_PICK), kind: 'cloneOther', group: g.group });
    const places: FolderRow[] = [
      ...(g.scratch ? [{ key: rowKey(machine, SCRATCH_PICK), kind: 'scratch' as const, scratch: g.scratch, group: g.group }] : []),
      ...(g.other ? [{ key: rowKey(machine, OTHER_PICK), kind: 'other' as const, group: g.group }] : []),
    ];
    (list === 'one' || machine === rail ? foot : rows).push(...places);
  }
  return [...rows, ...foot];
}
