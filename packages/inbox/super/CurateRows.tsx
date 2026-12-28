/**
 * "An agent curates"'s two rows, after Listen for (NewSuperRows.tsx, the new dialog's and the settings'):
 *
 * - Runs as: one quiet value whose menu offers "Running now" (the live sessions New message's To lists, by its names,
 *   without one the Inbox cannot wake: Inbox tool off, or a cloud agent) and "A new agent for each event" (the agents
 *   New message can start here, and those it can't, disabled with New message's own words). A new agent then shows
 *   its model · effort (Routines' LaunchChoiceButton and menu) and "in <project>" (New message's folder menu).
 * - Bring me: the person's own words, with a grey example inside the field and nothing under it.
 *
 * Every server read goes through curateApi.ts.
 */
import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { initialLaunchChoice } from '@plannotator/core/inbox-launch-choice';
import { inboxLaunchNotReadyWords } from '@plannotator/core/inbox-launch-ready';
import type { InboxScheduledFolder } from '@plannotator/core/inbox-scheduled-types';
import { inboxHostName } from '@plannotator/core/inbox-types';
import type { ComposeSessionsModel } from '../api';
import { LaunchChoiceButton, LaunchChoiceMenu } from '../compose/LaunchChoiceMenu';
import { FolderMenu } from '../compose/FolderMenu';
import { StartInLogo } from '../compose/StartsIn';
import { startInDefault, startInName, startInRowsHere } from '../compose/startIn';
import { SCRATCH_PICK, composeTargets, hostLabel } from '../compose/model';
import { composeSessionName, isCloudTarget } from '../compose/sessionNames';
import { tildePath } from '../format';
import { HostMark, Icon } from '../icons';
import { curateServer, type CurateReaderState, type ReaderPick } from './curateApi';
import { SUPER_WORDS as W } from './words';

type Popup = { portal: HTMLElement | null; phone: boolean };

/** New message's read (running sessions and what can start here), once per dialog. */
function useCurateSessions(): ComposeSessionsModel | null {
  const [model, setModel] = useState<ComposeSessionsModel | null>(null);
  useEffect(() => {
    let live = true;
    curateServer()
      .sessions()
      .then(
        (read) => live && setModel(read),
        () => live && setModel(null),
      );
    return () => {
      live = false;
    };
  }, []);
  return model;
}

/** The sessions Runs as offers: live, and ones the Inbox can wake (not Inbox off, not a cloud agent). */
export const wakeableTargets = (model: ComposeSessionsModel | null) => composeTargets(model?.projects ?? []).filter((t) => !t.inbox_off && !isCloudTarget(t));

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function folderWords(folder: InboxScheduledFolder | null, model: ComposeSessionsModel | null): string {
  if (!folder || 'scratch' in folder) return W.inScratch;
  if ('path' in folder) return W.inFolder(lastPart(folder.path));
  const project = model?.launch?.projects.find((p) => p.id === folder.project_id);
  return W.inFolder(project?.name ?? folder.project_id);
}

/** A watch's first pick of an agent: its cheap model when it offers one (the owner's money), else its last choice. */
const cheapChoice = (choices: Parameters<typeof initialLaunchChoice>[0]) => {
  const first = initialLaunchChoice(choices);
  const cheap = choices?.models.find((m) => /haiku|mini|flash/i.test(m));
  return cheap ? { ...first, model: cheap } : first;
};

/** `watch`: a scheduled watch's agent, a new one each check in a scratch folder: no running sessions, no folder. */
export function RunsAsValue({ pick, set, popup, labelledBy, state, watch = false }: { pick: ReaderPick | null; set: (pick: ReaderPick) => void; popup: Popup; labelledBy: string; state?: CurateReaderState | null; watch?: boolean }) {
  const model = useCurateSessions();
  const [choiceOpen, setChoiceOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const folderButton = useRef<HTMLButtonElement>(null);
  // The folder menu closed (a pick, Escape, Back): focus goes back to its button, as New message's does.
  const closeFolder = () => {
    setFolderOpen(false);
    folderButton.current?.focus();
  };
  const running = watch ? [] : wakeableTargets(model);
  const launch = model?.launch ?? null;
  const startable = launch?.agents ?? [];
  const blocked = launch?.not_ready ?? [];
  const home = model?.home ?? null;
  const firstProject = launch?.projects.find((p) => p.exists)?.id ?? null;
  const agentName = (agent: string) => startable.find((a) => a.agent === agent)?.name ?? inboxHostName(agent);
  const chosenSession = pick?.kind === 'session' ? running.find((t) => t.session === pick.session) ?? null : null;
  // A running session as To names it: its project, its own name, and where it runs when the Inbox knows (Rex's line).
  const sessionSaid = (t: (typeof running)[number]) => {
    const name = composeSessionName(t, null);
    return `${t.project.name}${name ? ` · ${name}` : ''}${t.place ? ` · Runs in ${t.place.line}` : ''}`;
  };
  // Where a new agent starts (New message's "Starts in"): a group in this menu, offered only where this computer can
  // start it more than one way; a place besides the background shows as its logo after the agent's name.
  const startsIn = pick?.kind === 'new' && launch?.start_in && startInRowsHere(launch.start_in, pick.agent).length > 1 ? launch.start_in : null;
  const startId = pick?.kind === 'new' ? (pick.start_in ?? startInDefault(launch?.start_in, pick.agent)) : 'inbox';
  const value =
    pick?.kind === 'session' ? (
      <>
        <HostMark host={pick.host} agent={pick.session} />
        <span className="sp-pv-t">
          {hostLabel(pick.host, chosenSession?.runtime)} {chosenSession && <span className="sp-dim">{sessionSaid(chosenSession)}</span>}
        </span>
      </>
    ) : pick?.kind === 'new' ? (
      <>
        <HostMark host={pick.agent} />
        <span className="sp-pv-t">{watch ? W.watchBy(agentName(pick.agent)) : popup.phone ? W.newPer(agentName(pick.agent)) : W.newFor(agentName(pick.agent))}</span>
        {startsIn && startId !== 'inbox' && (
          <span className="sp-pv-at" data-super-starts-in-value={startId}>
            <StartInLogo id={startId} />
            <span className="ib-sr">{W.startsInPlace(startInName(startId))}</span>
          </span>
        )}
      </>
    ) : (
      <span className="sp-pv-t sp-dim">{W.runsAsPick}</span>
    );
  const tick = (on: boolean) => <span className="sp-tick">{on && <Icon name="check" size={15} />}</span>;
  const choices = pick?.kind === 'new' ? startable.find((a) => a.agent === pick.agent)?.choices : undefined;
  const offered = !!choices && (choices.models.length > 0 || choices.efforts.length > 0);
  const choice = pick?.kind === 'new' ? { ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) } : {};
  const scratch = launch?.scratch && pick?.kind === 'new' ? { folder: tildePath(launch.scratch.root, home), root: tildePath(launch.scratch.root, home), trusted: true, agentName: agentName(pick.agent) } : null;
  const note =
    state?.state === 'ended' ? W.readerEnded : state?.state === 'cant_start' && pick?.kind === 'new' ? W.readerCantStart(inboxLaunchNotReadyWords({ agent: agentName(pick.agent), code: state.code ?? 'unknown', machine: null }).line) : null;
  return (
    <div className="sp-runs" data-super-runs-as={pick?.kind ?? ''}>
      <Menu.Root>
        <Menu.Trigger className="sp-pv" aria-labelledby={labelledBy} data-super-value="runs-as">
          {value}
          <Icon name="chevD" size={12} />
        </Menu.Trigger>
        <Menu.Portal container={popup.portal ?? undefined}>
          <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={popup.phone ? '' : undefined}>
            <Menu.Popup className="ib-pm sp-pm sp-pm-wide" data-super-menu="runs-as">
              {running.length > 0 && (
                <Menu.Group>
                  <Menu.GroupLabel className="ib-pm-glabel">{W.runningNow}</Menu.GroupLabel>
                  {running.map((t) => (
                    <Menu.Item key={t.session} className="ib-pmi sp-mi" label={hostLabel(t.host, t.runtime)} onClick={() => set({ kind: 'session', host: t.host, session: t.session })} data-super-runs-session={t.session}>
                      <HostMark host={t.host} agent={t.session} />
                      <span className="ib-pmi-l">
                        {hostLabel(t.host, t.runtime)} <span className="sp-dim">{sessionSaid(t)}</span>
                      </span>
                      {tick(pick?.kind === 'session' && pick.session === t.session)}
                    </Menu.Item>
                  ))}
                </Menu.Group>
              )}
              {running.length > 0 && startable.length + blocked.length > 0 && <Menu.Separator className="ib-pm-sep" />}
              {startable.length + blocked.length > 0 && (
                <Menu.Group>
                  {!watch && <Menu.GroupLabel className="ib-pm-glabel">{W.newEach}</Menu.GroupLabel>}
                  {startable.map((a) => (
                    <Menu.Item
                      key={a.agent}
                      className="ib-pmi sp-mi"
                      label={a.name}
                      onClick={() =>
                        set(
                          watch
                            ? { kind: 'new', agent: a.agent, ...cheapChoice(a.choices), folder: { scratch: true } }
                            : { kind: 'new', agent: a.agent, ...initialLaunchChoice(a.choices), folder: pick?.kind === 'new' && pick.folder ? pick.folder : firstProject ? { project_id: firstProject } : null },
                        )
                      }
                      data-super-runs-new={a.agent}
                    >
                      <HostMark host={a.agent} />
                      <span className="ib-pmi-l">{a.name}</span>
                      {tick(pick?.kind === 'new' && pick.agent === a.agent)}
                    </Menu.Item>
                  ))}
                  {blocked.map((n) => (
                    <Menu.Item key={n.agent} className="ib-pmi sp-mi" disabled label={n.name} data-super-runs-blocked={n.agent}>
                      <HostMark host={n.agent} />
                      <span className="sp-mi-t">
                        <span>{n.name}</span>
                        <span>{inboxLaunchNotReadyWords({ agent: n.name, code: n.code, machine: null, overSsh: n.over_ssh === true }).line}</span>
                      </span>
                    </Menu.Item>
                  ))}
                </Menu.Group>
              )}
              {startsIn && pick?.kind === 'new' && (
                <>
                  <Menu.Separator className="ib-pm-sep" />
                  <Menu.Group>
                    <Menu.GroupLabel className="ib-pm-glabel">{W.startsIn}</Menu.GroupLabel>
                    {startInRowsHere(startsIn, pick.agent).map((row) => (
                      <Menu.Item key={row.id} className="ib-pmi sp-mi" disabled={row.off} label={row.name} onClick={() => set({ ...pick, start_in: row.id })} data-super-starts-in={row.id}>
                        <span className="sp-mi-mk" aria-hidden="true">
                          <StartInLogo id={row.id} />
                        </span>
                        <span className="ib-pmi-l">
                          {row.name} {row.note && <span className="sp-dim">{row.note}</span>}
                        </span>
                        {tick(row.id === startId)}
                      </Menu.Item>
                    ))}
                  </Menu.Group>
                </>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {pick?.kind === 'new' && (
        <span className="sp-runs-more">
          {offered && (
            <span className="sp-runs-at">
              <LaunchChoiceButton choice={choice} choices={choices!} open={choiceOpen} className="sp-pv" onToggle={() => setChoiceOpen((was) => !was)} />
              {choiceOpen && <LaunchChoiceMenu choice={choice} choices={choices!} phone={popup.phone} onClose={() => setChoiceOpen(false)} onChoice={(next) => set({ ...pick, model: next.model, effort: next.effort })} />}
            </span>
          )}
          {!watch && <span className="sp-runs-at">
            {/* data-compose-folder: FolderMenu's outside press leaves this button to toggle the menu itself. */}
            <button
              ref={folderButton}
              type="button"
              className="sp-pv"
              aria-haspopup="true"
              aria-expanded={folderOpen}
              disabled={!launch}
              onClick={() => setFolderOpen((was) => !was)}
              data-super-value="folder"
              data-compose-folder=""
            >
              <span className="sp-pv-t">{folderWords(pick.folder, model)}</span>
              <Icon name="chevD" size={12} />
            </button>
            {folderOpen && launch && (
              <FolderMenu
                projects={launch.projects}
                selected={pick.folder && 'scratch' in pick.folder ? SCRATCH_PICK : pick.folder && 'project_id' in pick.folder ? pick.folder.project_id : null}
                home={home}
                phone={popup.phone}
                onPick={(picked) => {
                  closeFolder();
                  set({ ...pick, folder: { project_id: picked.id } });
                }}
                onFolder={(path) => {
                  closeFolder();
                  set({ ...pick, folder: { path } });
                }}
                folderPicked={pick.folder && 'path' in pick.folder ? { folder: tildePath(pick.folder.path, home), machine: null } : null}
                scratch={scratch}
                onScratch={() => {
                  closeFolder();
                  set({ ...pick, folder: { scratch: true } });
                }}
                onClose={closeFolder}
              />
            )}
          </span>}
        </span>
      )}
      {note && (
        <span className="sp-note sp-bad" data-super-reader-state={state?.state}>
          {note}
        </span>
      )}
    </div>
  );
}

/** "Bring me": the person's own words, with one grey example inside, the same for every app. */
export function BringMeValue({ text, set, labelledBy, watch = false }: { text: string; set: (text: string) => void; labelledBy: string; watch?: boolean }) {
  return (
    <div className="sp-bring">
      <textarea className="sp-bring-in" rows={2} value={text} placeholder={watch ? W.watchPlaceholder : W.bringPlaceholder} aria-labelledby={labelledBy} onChange={(e) => set(e.target.value)} data-super-bring={watch ? 'watch' : ''} />
    </div>
  );
}
