import { Fragment, useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { inboxPermissionCodeSpans } from '@plannotator/core/inbox-permission';
import { Icon } from '../icons';
import { tildePath } from '../format';
import { FolderPath } from './ToPicker';
import { SCRATCH_PICK } from './model';
import { HomeFolderBrowser } from './HomeFolderBrowser';
import { drivePathOf, placeOf, unpluggedDrive } from './homeFolders';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { CLONE_OTHER_PICK, CLONE_PICK, drivePick, OTHER_PICK, rowKey, untrustedHint, useFolderMenu, type FolderMenuProps } from './useFolderMenu';

export { resetCloneChecksForTests, type ClonePick, type FolderGroup, type ScratchRow } from './useFolderMenu';

/**
 * The folder menu (launch, UX screen 03): where a new session starts, picked
 * from the Inbox's own projects (the most recently active first, ✓ on the
 * one To names), so a typo can never start an agent in the wrong folder.
 * The To picker's look and keys: a filter, ↓ ↑ and Enter, Escape closes the
 * menu only. A project whose folder is gone is listed struck through, and
 * picking it gets compose's folder-missing note (screen 13).
 *
 * Last, under a line: "New scratch folder" and the folder a Send would make
 * (`<root>/<thread-name slug>`). While the agent does not trust the root yet
 * and no press of Trust and start can (a root at home) it reads "New
 * scratch folder · trust it once", shows the root, and says under it that the
 * first start asks to trust the root once: that start fails as untrusted, and
 * its run line trusts the root (Trust folder, or Open in Terminal), so one
 * trust covers every scratch folder after it.
 *
 * Linked machines (remote launch, the picker's A): `groups` lists the projects
 * by machine, each under its machine's caption ("MacBook · this computer",
 * "Mac mini · asleep"), the machine the person started an agent on last first,
 * a project on several machines under each. A group's own scratch row ends it.
 * A machine where the agent can't start shows one disabled line, with its
 * command to copy when there is one. The filter matches a project's name or
 * path, or the machine's name; the keys walk every row of every group.
 *
 * "Another folder on <machine>…" (approval addendum "existing folders", `onFolder`): the quiet last row of each
 * group ("Another folder…" with no machine words when there is only this computer). Picked, the menu turns into
 * that machine's folder browser (HomeFolderBrowser.tsx) until a folder is picked or the person goes back.
 *
 * A path in the filter (approval "launch-create-clone", B4: typed or pasted, `~/…`, `/…`, quoted or `file://`): only
 * the projects under that path stay, and each machine's "Another folder…" row carries the path and opens its browser
 * there. The browser's path is kept per machine while compose is open (`kept`), so going back and in again keeps it (D2).
 *
 * A git URL in the filter (approval "launch-create-clone", C1-C17, `onClone`): each machine offers "Clone <repo> and
 * start" into the folder where that machine would clone it (asked of it: its last clone folder, else where its
 * projects live, else home; the repo's name, or the next free one), or "Start in <name> · already cloned" where that
 * repo is there already, then "Clone into another folder…" (its folder browser in clone mode). Under them one line
 * says how. A quiet check after the paste dims a machine whose git can't sign in to the host, still pickable (C11). An
 * unknown host is checked before it is offered ("Checking git.acme.dev…"); an account or a page that isn't a repo is
 * said in one line. An asleep machine's row is still offered, with no "another folder" row (its folders can't be read).
 *
 * Drives (approval "inbox-launch-any-folder"): after "Another folder…", one quiet row per drive the machine has
 * mounted ("Studio SSD…", "Backup… · network drive"); picked, the folder browser opens at that drive. A project whose
 * drive isn't plugged in is struck through with "· Archive isn't connected"; one on a network drive that isn't
 * answering says "· Backup isn't responding".
 */
export function FolderMenu(props: FolderMenuProps) {
  const { selected, selectedMachine = null, home, phone, onPick, onScratch, onClose, onClone, agentName = null, clonePicked = null } = props;
  // The keys walk the projects, then the scratch row, then "Another folder…", group after group.
  const { query, setQuery, grouped, other, browser, browserKey, git, repo, repoShown, gitLine, checking, shown, rows, ids, unpickable, hlId, setHlId, choose, openOther, openDrive, openCloneOther, pickClone, onPaste, copy, copied } = useFolderMenu(props);
  const found = ids.indexOf(hlId ?? '');
  const hl = ids.length === 0 ? -1 : found >= 0 ? found : 0;
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const optionId = (i: number) => `ib-cp-f-${uid}-${i}`;
  const inputRef = useRef<HTMLInputElement>(null);
  const ref = useRef<HTMLDivElement>(null);

  // Back from the folder browser too: the filter, with "Another folder…" still the highlighted row.
  useEffect(() => {
    if (!other) inputRef.current?.focus();
  }, [other]);
  useLayoutEffect(() => {
    document.getElementById(optionId(hl))?.scrollIntoView?.({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hl]);
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target && !ref.current?.contains(target) && !target.closest('[data-compose-folder]')) onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);

  const onKey = (event: ReactKeyboardEvent) => {
    // The folder browser takes its own keys.
    if (holdsImeEscape(event) || isImeCompositionKey(event) || other) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (ids.length === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      let next = hl;
      for (let n = 0; n < ids.length; n++) {
        next = (next + step + ids.length) % ids.length;
        if (!unpickable(rows[next])) break;
      }
      setHlId(ids[next]!);
      return;
    }
    if (event.key === 'Enter') {
      // The copy button of a machine's line takes its own Enter.
      if ((event.target as Element).closest?.('[data-compose-folder-copy]')) return;
      event.preventDefault();
      if (hl >= 0 && rows[hl]) choose(rows[hl]);
    }
  };

  let at = 0;
  if (other && browser) {
    return (
      <div className="ib-cp-picker ib-cp-folders" ref={ref} data-compose-folders="" data-other-folder={other.machine ?? 'self'} data-phone={phone ? '' : undefined}>
        <HomeFolderBrowser key={browserKey} {...browser} />
      </div>
    );
  }
  return (
    <div className="ib-cp-picker ib-cp-folders" ref={ref} data-compose-folders="" data-grouped={grouped ? '' : undefined} data-phone={phone ? '' : undefined} onKeyDown={onKey}>
      {phone && (
        <div className="ib-cp-pickhead">
          <button type="button" className="ib-cp-back" onClick={onClose}>
            <Icon name="chevL" size={16} />
            Back
          </button>
          <span>Start in</span>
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
          aria-controls={`ib-cp-flist-${uid}`}
          aria-activedescendant={hl >= 0 ? optionId(hl) : undefined}
          aria-label={onClone ? 'Find a project or paste a git URL' : 'Find a project'}
          placeholder={onClone ? 'Find a project or paste a git URL' : 'Find a project'}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onPaste={onPaste}
        />
      </div>
      <div className="ib-cp-list" role="listbox" id={`ib-cp-flist-${uid}`} aria-label="Projects">
        {rows.length === 0 && !shown.some((g) => g.notice) && !git && <div className="ib-cp-none">No project matches.</div>}
        {shown.map((g, gi) => {
          const group = g.group;
          const gHome = grouped ? group.home : home;
          const on = grouped ? `${group.name}${group.quiet ? `, ${group.quiet}` : ''}` : null;
          return (
            <Fragment key={group.machine ?? ''}>
              {grouped && (
                <div className={`ib-cp-cap${gi > 0 ? ' ib-cp-cap-line' : ''}`} aria-hidden="true" data-compose-folder-group={group.machine ?? 'self'}>
                  <b dir="auto">{group.name}</b>
                  {group.quiet ? ` · ${group.quiet}` : ''}
                </div>
              )}
              {g.notice && (
                <div
                  className="ib-cp-opt ib-cp-fopt ib-cp-fnotice"
                  role="option"
                  aria-selected={false}
                  aria-disabled="true"
                  // The line names the row; what to do there is its description (read after it).
                  aria-labelledby={`${uid}-notice-${gi}`}
                  aria-describedby={g.notice.fix ? `${uid}-fix-${gi}` : undefined}
                  data-compose-folder-notice={group.machine ?? 'self'}
                >
                  <Icon name="info" size={15} />
                  <span className="ib-cp-op">
                    <span id={`${uid}-notice-${gi}`}>{g.notice.line}</span>
                    {g.notice.fix && (
                      <span className="ib-cp-ffix" id={`${uid}-fix-${gi}`} data-compose-folder-fix="">
                        {inboxPermissionCodeSpans(g.notice.fix).map((part, i) => (part.code ? <code key={i}>{part.text}</code> : <Fragment key={i}>{part.text}</Fragment>))}
                      </span>
                    )}
                  </span>
                  {g.notice.command && (
                    <button
                      type="button"
                      className="ib-lnk ib-cp-fcopy"
                      aria-label={`Copy the command to run on ${group.name}`}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void copy(g.notice!.command!, group.machine ?? '')}
                      data-compose-folder-copy=""
                    >
                      {copied === (group.machine ?? '') ? 'Copied' : 'Copy'}
                    </button>
                  )}
                </div>
              )}
              {g.projects.map((project) => {
                const i = at++;
                const folder = tildePath(project.root, gHome);
                const last = grouped && project.id === group.last;
                // Its drive isn't plugged in, or (a network drive) isn't answering: said after its name.
                const unplugged = project.exists ? null : unpluggedDrive(project.root, group.drives);
                const slowDrive = project.exists && project.slow ? (placeOf(project.root, group.drives ?? [])?.name ?? null) : null;
                // On a drive: "Studio SSD › footage-tools", not a path cut to "/Volu…".
                const onDrive = drivePathOf(project.root, group.drives);
                return (
                  <div
                    key={project.id}
                    id={optionId(i)}
                    role="option"
                    aria-selected={!unplugged && i === hl}
                    aria-disabled={unplugged ? 'true' : undefined}
                    aria-label={`${project.name}${last ? ', you started it here last' : ''}, ${folder}${on ? `, on ${on}` : ''}${unplugged ? `, ${unplugged} isn't connected. Connect it to start here.` : project.exists ? (slowDrive ? `, ${slowDrive} isn't responding` : '') : ', not there any more'}`}
                    className={`ib-cp-opt ib-cp-fopt${unplugged ? ' ib-cp-unplugged' : ''}${!unplugged && i === hl ? ' ib-hl' : ''}`}
                    data-compose-folder-option={project.id}
                    data-compose-folder-machine={group.machine ?? undefined}
                    data-missing={project.exists ? undefined : ''}
                    onPointerMove={() => !unplugged && i !== hl && setHlId(rowKey(group.machine, project.id))}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => !unplugged && onPick(project, group.machine)}
                  >
                    <Icon name="folder" size={15} />
                    {project.exists ? (
                      <span className="ib-cp-op" dir="auto">
                        {project.name}
                        {last && <span className="ib-cp-trust"> · you started it here last</span>}
                        {slowDrive && <span className="ib-cp-trust"> · {slowDrive} isn't responding</span>}
                      </span>
                    ) : unplugged ? (
                      <span className="ib-cp-op" dir="auto" data-compose-folder-unplugged={unplugged}>
                        <s>{project.name}</s>
                        <span className="ib-cp-trust">
                          {' '}
                          · {unplugged} isn't connected<span className="ib-cp-unplug-why">. Connect it to start here.</span>
                        </span>
                      </span>
                    ) : (
                      <s className="ib-cp-op" dir="auto">
                        {project.name}
                      </s>
                    )}
                    {unplugged ? <span className="ib-cp-of">Connect it to start here</span> : <FolderPath path={folder} drive={onDrive} />}
                    <span className="ib-cp-check" aria-hidden="true">
                      {project.id === selected && group.machine === selectedMachine && <Icon name="check" size={15} />}
                    </span>
                  </div>
                );
              })}
              {g.scratch &&
                (() => {
                  const i = at++;
                  const s = g.scratch;
                  return (
                    <>
                      {!grouped && g.projects.length > 0 && <div className="ib-cp-cap-line" role="presentation" />}
                      <div
                        id={optionId(i)}
                        role="option"
                        aria-selected={hl === i}
                        aria-label={`${s.trusted ? `New scratch folder, ${s.folder}` : `New scratch folder in ${s.root}. ${untrustedHint(s)}`}${on ? `, on ${on}` : ''}`}
                        className={`ib-cp-opt ib-cp-fopt ib-cp-scratch${hl === i ? ' ib-hl' : ''}`}
                        data-compose-folder-option={SCRATCH_PICK}
                        data-compose-folder-machine={group.machine ?? undefined}
                        data-untrusted={s.trusted ? undefined : ''}
                        onPointerMove={() => hl !== i && setHlId(rowKey(group.machine, SCRATCH_PICK))}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => onScratch?.(group.machine)}
                      >
                        <Icon name="folderPlus" size={15} />
                        <span className="ib-cp-op">
                          New scratch folder
                          {!s.trusted && <span className="ib-cp-trust"> · trust it once</span>}
                        </span>
                        <FolderPath path={s.trusted ? s.folder : s.root} />
                        <span className="ib-cp-check" aria-hidden="true">
                          {selected === SCRATCH_PICK && group.machine === selectedMachine && <Icon name="check" size={15} />}
                        </span>
                      </div>
                      {!s.trusted && (
                        <div className="ib-cp-scratch-hint" aria-hidden="true" data-compose-scratch-hint="">
                          {untrustedHint(s)}
                        </div>
                      )}
                    </>
                  );
                })()}
              {g.other &&
                (() => {
                  const i = at++;
                  const words = grouped ? `Another folder on ${group.name}…` : 'Another folder…';
                  return (
                    <>
                      {!grouped && !g.scratch && g.projects.length > 0 && <div className="ib-cp-cap-line" role="presentation" />}
                      <div
                        id={optionId(i)}
                        role="option"
                        aria-selected={hl === i}
                        aria-label={`${words.replace(/…$/, '')}${g.path ? `, ${g.path}` : ''}`}
                        className={`ib-cp-opt ib-cp-fopt ib-cp-other${hl === i ? ' ib-hl' : ''}`}
                        data-compose-folder-other={group.machine ?? 'self'}
                        onPointerMove={() => hl !== i && setHlId(rowKey(group.machine, OTHER_PICK))}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => openOther(group.machine)}
                      >
                        <Icon name="folder" size={15} />
                        <span className="ib-cp-op" dir="auto">
                          {words}
                        </span>
                        {g.path ? <FolderPath path={g.path} /> : <span />}
                        <span className="ib-cp-check" aria-hidden="true" />
                      </div>
                    </>
                  );
                })()}
              {g.drives.map((drive) => {
                const i = at++;
                return (
                  <div
                    key={drive.path}
                    id={optionId(i)}
                    role="option"
                    aria-selected={hl === i}
                    aria-label={`${drive.name}${drive.network ? ', network drive' : ''}, ${drive.path}${on ? `, on ${on}` : ''}`}
                    className={`ib-cp-opt ib-cp-fopt ib-cp-other ib-cp-drive${hl === i ? ' ib-hl' : ''}`}
                    data-compose-folder-drive={drive.path}
                    onPointerMove={() => hl !== i && setHlId(rowKey(group.machine, drivePick(drive)))}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => openDrive(group.machine, drive)}
                  >
                    <Icon name={drive.network ? 'globe' : 'drive'} size={15} />
                    <span className="ib-cp-op" dir="auto">
                      {drive.name}…{drive.network && <span className="ib-cp-trust"> · network drive</span>}
                    </span>
                    <FolderPath path={drive.path} />
                    <span className="ib-cp-check" aria-hidden="true" />
                  </div>
                );
              })}
              {g.clone &&
                (() => {
                  const i = at++;
                  const c = g.clone;
                  const r = repo!;
                  const place = `${c.path}${r.branch ? ` · ${r.branch}` : ''}`;
                  const picked = !!clonePicked && clonePicked.machine === group.machine && clonePicked.folder === c.path;
                  const machineName = grouped ? group.name : null;
                  const cant = `${machineName ?? 'This computer'} can't sign in to ${r.host}`;
                  const aria = c.already
                    ? `Start in ${c.name}, ${c.path}, already cloned${machineName ? `, on ${machineName}` : ''}`
                    : c.cantSignIn
                      ? `Clone ${r.slug}${machineName ? ` on ${machineName}` : ''}. ${cant}.`
                      : `Clone ${r.slug} and start, into ${c.path}${r.branch ? `, branch ${r.branch}` : ''}${machineName ? `, on ${machineName}` : ''}${c.taken ? `. ${c.taken} is another folder` : ''}${picked ? ', chosen' : ''}`;
                  return (
                    <div
                      id={optionId(i)}
                      role="option"
                      aria-selected={hl === i}
                      aria-label={aria}
                      className={`ib-cp-opt ib-cp-fopt ib-cp-clone${c.cantSignIn ? ' ib-cp-clone-cant' : ' ib-hfb-start'}${phone ? ' ib-hfb-two' : ''}${hl === i ? ' ib-hl' : ''}`}
                      data-compose-folder-clone={group.machine ?? 'self'}
                      data-clone-path={c.path}
                      data-clone-already={c.already ? '' : undefined}
                      data-clone-cant={c.cantSignIn ? '' : undefined}
                      onPointerMove={() => hl !== i && setHlId(rowKey(group.machine, CLONE_PICK))}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => pickClone(group, c)}
                    >
                      <Icon name={c.already ? 'check' : c.cantSignIn ? 'warn' : 'gitBranch'} size={15} />
                      <span className="ib-cp-op" dir="auto">
                        {c.already ? (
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
                        )}
                        {/* A phone hides the path column: the clone's place goes on a second line (G5). */}
                        {phone && <span className="ib-hfb-sub">{c.cantSignIn ? cant : place}</span>}
                      </span>
                      <FolderPath path={c.cantSignIn ? cant : place} />
                      <span className="ib-cp-check" aria-hidden="true">
                        {picked && <Icon name="check" size={15} />}
                      </span>
                    </div>
                  );
                })()}
              {g.cloneOther &&
                (() => {
                  const i = at++;
                  return (
                    <div
                      id={optionId(i)}
                      role="option"
                      aria-selected={hl === i}
                      aria-label={grouped ? `Clone into another folder on ${group.name}` : 'Clone into another folder'}
                      className={`ib-cp-opt ib-cp-fopt ib-cp-other${hl === i ? ' ib-hl' : ''}`}
                      data-compose-folder-clone-other={group.machine ?? 'self'}
                      onPointerMove={() => hl !== i && setHlId(rowKey(group.machine, CLONE_OTHER_PICK))}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => openCloneOther(group)}
                    >
                      <Icon name="folder" size={15} />
                      <span className="ib-cp-op">Clone into another folder…</span>
                      <span />
                      <span className="ib-cp-check" aria-hidden="true" />
                    </div>
                  );
                })()}
            </Fragment>
          );
        })}
        {checking && (
          <div className="ib-cp-none ib-cp-checking" role="status" data-compose-clone-note="checking">
            <span className="ib-run-spin" aria-hidden="true" />
            {checking}
          </div>
        )}
        {gitLine && (
          <div className="ib-cp-none" role="status" data-compose-clone-note="line">
            {gitLine}
          </div>
        )}
        {repoShown && rows.some((row) => row.kind === 'clone') && (
          <>
            <div className="ib-cp-cap-line" role="presentation" />
            <div className="ib-cp-explain" data-compose-clone-explain="">
              Cloned with that machine's own git sign-in, into the folder where its other projects live.{agentName ? ` ${agentName} starts when the clone is done.` : ''}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
