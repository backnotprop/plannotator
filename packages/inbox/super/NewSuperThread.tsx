/**
 * New super thread: one dialog of one fixed size (720 × 588 on a computer, a sheet on a phone) whose height never
 * changes between its two steps (super.css `.sp-new`). An existing super thread's settings are SuperDialog.tsx's.
 *
 * Step 1, the chooser: the title and a quiet "?" whose Tip says what a super thread is; the two modes as two cards
 * with a radio dot (Event per thread; An agent curates, pickable only while the server lists `needs_me` in `modes`,
 * curateApi.ts, else "Coming later."); "Start from one of your sources"; "Or try a ready-made one" (template cards: mark, name, one
 * line, the recipe). Only what the back end watches today is offered (GitHub and its ready-made ones); the next
 * sources join `SOURCES` and `SUPER_STARTERS` as theirs land. Last, "On this computer": a watch with no app, straight
 * to its schedule; then, where Routines are offered (not on Windows, unless a linked computer has them on), "Prompt on a
 * schedule" (the routine editor's new one; with Routines off everywhere its press turns them on here first, as Settings'
 * switch does). With no Composio
 * key (or one not working), "More apps" takes one (ComposioKeyRow.tsx) and the apps appear; "Any app" ends with Remove
 * Composio key. The foot: Cancel.
 *
 * Step 2, the setup (NewSuperRows.tsx): back, the mark (its icon menu), the name, the GitHub connection line
 * (SuperGitHubLine.tsx: Signed in, or Sign in), then the rows and Try it. The foot: Cancel, Start watching (held back
 * while Add a repo's text is not owner/repo; a right one is added by the press). Back returns to step 1: picking the
 * same source or ready-made one again finds step 2 as it was left, picking another starts fresh.
 */
import { useEffect, useId, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { Modal } from '../components/Updates';
import { usePhone } from '../phone';
import { SuperMark } from './rowLook';
import { closeSuperDialog, superDialogMachine, useSuperDialogMachine } from './dialogState';
import { superComputerName, superDialogComputer } from './superWhere';
import { createSuperThread, useSuperSources } from './superStore';
import { SuperRunsOn } from './SuperComputers';
import { GITHUB_DEFAULT, SUPER_STARTERS, superErrorWords } from './superInput';
import { SuperGitHubLine } from './SuperGitHubLine';
import type { InboxComposioToolkit } from '@plannotator/core/inbox-types';
import { readComposioApps, readComposioStart, saveComposioKey } from './composioApps';
import { ComposioKeyRow } from './ComposioKeyRow';
import { forgetMissingLogos } from './AppLogo';
import { AppLine, connectionOf } from './AppParts';
import { farRoutinesOn, useScheduled } from '../scheduled/store';
import { openRoutine } from './RoutineSettingsItem';
import { saveRoutinesOn } from '../routinesIntro';

/** What the app list says of an app's logo: false when it has none (no request), unknown when the list does not name it. */
const logoKnown = (apps: readonly InboxComposioToolkit[], slug: string): boolean | undefined => {
  const app = apps.find((a) => a.slug === slug);
  return app ? !!app.logo : undefined;
};
import { appHeld, curateHeld, NewSuperRows, pendingProblem, SuperIconMenu, superInputOfDraft, watchHeld, withPendingAdded, type SuperDraft } from './NewSuperRows';
import { SUPER_WORDS as W } from './words';

type Starter = (typeof SUPER_STARTERS)[number];

/** The sources the first step offers: those the back end watches today. */
const SOURCES: readonly { id: 'github'; name: string; what: string }[] = [{ id: 'github', name: 'GitHub', what: W.githubWhat }];

/** "On this computer": a watch from the start, with no app (its Listen for offers only the schedule). */
const LOCAL = 'local';
const localDraft = (computer: string | null): SuperDraft => ({ ...draftOf(null, 'every'), name: computer ? W.onComputerThere(computer) : W.onComputerName, icon: '', reasons: [], grouping: 'rolling', watch: { every: 10, what: '' }, local: true });

const draftOf = (starter: Starter | null, reach: SuperDraft['reach'], app: InboxComposioToolkit | null = null): SuperDraft => ({
  name: app?.name ?? starter?.name ?? W.defaultName,
  icon: app ? '' : 'github',
  app: app ? { slug: app.slug, name: app.name } : null,
  repos: [],
  reasons: app ? [] : [...(starter?.reasons ?? GITHUB_DEFAULT.reasons)],
  grouping: starter?.grouping ?? GITHUB_DEFAULT.grouping,
  pending: '',
  pendingProblem: null,
  reach,
  reader: null,
  prompt: '',
  watch: null,
});

export function NewSuperThread() {
  const id = useId();
  const phone = usePhone();
  // The computer it is made on ("Runs on", SuperComputers.tsx): its GitHub, its apps, its agents.
  const machine = useSuperDialogMachine();
  const { github, curate } = useSuperSources(machine);
  const [step, setStep] = useState<1 | 2>(1);
  // Where the second step came from (a source or a ready-made one) and what it holds.
  const [from, setFrom] = useState<string | null>(null);
  const [draft, setDraft] = useState<SuperDraft>(() => draftOf(null, 'every'));
  // The first step's mode card: "An agent curates" only while the server says it reads events with an agent.
  const mode: SuperDraft['reach'] = curate ? draft.reach : 'every';
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  // One key for this dialog's create: a lost answer and a second press make one super thread (the server keeps it).
  const [createKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  // The Composio apps (composioApps.ts), connected first, read once with the dialog; none when Composio is not set up.
  const [apps, setApps] = useState<InboxComposioToolkit[]>([]);
  // "Any app": the sources give way to a search over every app Composio has.
  const [anyApp, setAnyApp] = useState(false);
  const composio = apps.length > 0;
  // A routine, offered where Routines are (here, or on a linked computer): the routine editor's new one. Off everywhere,
  // the press turns them on here (the one switch: Settings' own save, its login item with it), then opens the editor.
  const scheduled = useScheduled();
  const routinesOn = scheduled.on === true || farRoutinesOn(scheduled);
  const [routineError, setRoutineError] = useState<string | null>(null);
  const newRoutine = async () => {
    if (!routinesOn) {
      setBusy(true);
      setRoutineError(null);
      const saved = await saveRoutinesOn().catch(() => null);
      setBusy(false);
      if (!saved?.on) return setRoutineError(W.routinesNotOn);
    }
    closeSuperDialog();
    openRoutine('new');
  };
  // No apps from Composio (no key, or the saved one not working): "More apps" takes a key (ComposioKeyRow.tsx).
  const [needsKey, setNeedsKey] = useState(false);
  const [keyProblem, setKeyProblem] = useState<string | null>(null);
  const readApps = (live = () => true) =>
    readComposioStart(50).then(
      (read) => {
        forgetMissingLogos();
        if (live()) flushSync(() => (setApps(read.apps), setNeedsKey(read.needsKey), setKeyProblem(read.problem)));
      },
      () => {},
    );
  useEffect(() => {
    let live = true;
    void readApps(() => live);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const keyRemoved = () => {
    setAnyApp(false);
    setApps([]);
    setNeedsKey(true);
    setKeyProblem(null);
  };
  const go = (key: string, starter: Starter | null, app: InboxComposioToolkit | null = null) => {
    // An app found by the search joins the read ones, so step 2's line knows whether it is connected.
    if (app && !apps.some((a) => a.slug === app.slug)) setApps((had) => [...had, app]);
    if (key !== from) {
      setFrom(key);
      setDraft(key === LOCAL ? localDraft(superDialogComputer()) : draftOf(starter, mode, app));
    }
    setError(null);
    setStep(2);
  };
  useEffect(() => {
    // The pressed button left with its step: focus goes to the new step's first control.
    if (from !== null) portal?.querySelector<HTMLElement>(step === 2 ? '[data-super-back]' : `[data-super-pick="${from}"]`)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);
  const set = (change: Partial<SuperDraft>) => {
    setError(null);
    setDraft((had) => ({ ...had, ...change }));
  };
  // "Add a repo"'s text not added yet: a right one is added by the press, a wrong one holds the press back.
  // "An agent curates" picked while the server stopped reading events with an agent: held, never sent either way.
  const held = pendingProblem(draft) !== null || appHeld(draft) || watchHeld(draft) || curateHeld({ ...draft, reach: mode }) || (draft.reach === 'needs_me' && !curate);
  const start = async () => {
    const sent = withPendingAdded(draft);
    if (sent !== draft) setDraft(sent);
    setBusy(true);
    try {
      await createSuperThread(superInputOfDraft(sent), machine, createKey);
      closeSuperDialog();
    } catch (e) {
      setError(superErrorWords(e));
    } finally {
      setBusy(false);
    }
  };
  const close = phone && (
    <button type="button" className="ib-iconbtn sp-x" aria-label={W.close} onClick={closeSuperDialog} data-super-close="">
      <Icon name="x" size={18} />
    </button>
  );
  return (
    <Modal labelledBy={`${id}-t`} testId="super" onClose={closeSuperDialog} className="sp-new" initialFocus="[data-super-source]">
      <div className="sp-new-in" ref={setPortal} data-super-step={step}>
        {step === 1 ? (
          <>
            <div className="sp-nh">
              <h2 id={`${id}-t`}>{W.newTitle}</h2>
              <Tip content={<span className="sp-tip">{W.about}</span>}>
                <button type="button" className="ib-iconbtn sp-about" aria-label={W.aboutLabel} data-super-about="">
                  <Icon name="question" size={15} />
                </button>
              </Tip>
              {close}
            </div>
            <div className="sp-nb">
              <SuperRunsOn />
              <div className="sp-modes" role="radiogroup" aria-label={W.mode} data-super-modes="">
                <button type="button" role="radio" aria-checked={mode === 'every'} className="sp-mode" onClick={() => set({ reach: 'every' })} data-super-mode="every">
                  <span className="sp-radio" aria-hidden="true" />
                  <span className="sp-mode-t">
                    <b>{W.modeEvery}</b>
                    <span>{W.modeEveryWhat}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'needs_me'}
                  aria-disabled={curate ? undefined : true}
                  className="sp-mode"
                  onClick={curate ? () => set({ reach: 'needs_me' }) : undefined}
                  data-super-mode="agent"
                >
                  <span className="sp-radio" aria-hidden="true" />
                  <span className="sp-mode-t">
                    <b>{W.modeAgent}</b>
                    <span>{curate ? W.modeAgentWhatOn : W.modeAgentWhat}</span>
                  </span>
                </button>
              </div>
              <p className="sp-hd">{W.sourcesTitle}</p>
              {anyApp ? (
                <AnyAppSearch pick={(app) => go(`app:${app.slug}`, null, app)} back={() => setAnyApp(false)} keyRemoved={keyRemoved} />
              ) : (
              <>
              <div className="sp-srcs">
                {SOURCES.map((s) => (
                  <button key={s.id} type="button" className="sp-src" onClick={() => go(s.id, null)} data-super-source={s.id} data-super-pick={s.id}>
                    <span className="sp-src-mk" aria-hidden="true">
                      <SuperMark source={s.id} size={22} />
                    </span>
                    <span className="sp-src-t">
                      <b>{s.name}</b>
                      <span>{s.what}</span>
                    </span>
                  </button>
                ))}
                {/* The apps the person connected (a few: the rest are a search away), then "Any app". */}
                {apps.filter((app) => app.connected).slice(0, 4).map((app) => (
                  <AppCard key={app.slug} app={app} pick={() => go(`app:${app.slug}`, null, app)} />
                ))}
                {composio && (
                  <button type="button" className="sp-src" onClick={() => setAnyApp(true)} data-super-source="any">
                    <span className="sp-src-mk" aria-hidden="true">
                      <Icon name="search" size={20} />
                    </span>
                    <span className="sp-src-t">
                      <b>{W.anyApp}</b>
                      <span>{W.anyAppWhat}</span>
                    </span>
                  </button>
                )}
                <button type="button" className="sp-src" onClick={() => go(LOCAL, null)} data-super-source={LOCAL} data-super-pick={LOCAL}>
                  <span className="sp-src-mk" aria-hidden="true">
                    <Icon name="terminal" size={20} />
                  </span>
                  <span className="sp-src-t">
                    <b>{machine ? W.onComputerThere(superComputerName(machine)) : W.onComputer}</b>
                    <span>{W.onComputerWhat}</span>
                  </span>
                </button>
                {needsKey && <ComposioKeyRow problem={keyProblem} removed={keyRemoved} saved={() => void readApps().then(() => portal?.querySelector<HTMLElement>('[data-super-source="any"]')?.focus())} />}
              </div>
              {error && (
                <p className="sp-err" role="alert">
                  {error}
                </p>
              )}
              <p className="sp-hd sp-hd2">{W.startersTitle}</p>
              <div className="sp-tpls">
                {SUPER_STARTERS.map((s) => (
                  <button key={s.id} type="button" className="sp-tpl" onClick={() => go(s.id, s)} data-super-starter={s.id} data-super-pick={s.id}>
                    <span className="sp-tpl-h">
                      <SuperMark source={s.source} size={15} />
                      <b>{s.name}</b>
                    </span>
                    <span className="sp-tpl-d">{s.what}</span>
                    <span className="sp-tpl-r">
                      {s.recipe.map((part, i) => (
                        <span key={part}>
                          {part}
                          {i < s.recipe.length - 1 && <i aria-hidden="true">·</i>}
                        </span>
                      ))}
                    </span>
                  </button>
                ))}
              </div>
              {/* A routine is its own kind, not an event source: no mode applies to it, so it sits apart, after the events' choices. */}
              {(routinesOn || scheduled.offered) && (
                <>
                  <p className="sp-hd sp-hd2">{W.routinesTitle}</p>
                  <div className="sp-srcs">
                    <button type="button" className="sp-src" disabled={busy} onClick={() => void newRoutine()} data-super-source="routine">
                      <span className="sp-src-mk" aria-hidden="true">
                        <Icon name="scheduled" size={20} />
                      </span>
                      <span className="sp-src-t">
                        <b>{W.routine}</b>
                        <span>{W.routineWhat}</span>
                      </span>
                    </button>
                  </div>
                  {routineError && (
                    <p className="sp-err" role="alert">
                      {routineError}
                    </p>
                  )}
                </>
              )}
              </>
              )}
            </div>
            {!phone && (
              <div className="sp-nf">
                <span className="sp-sp" />
                <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
                  {W.cancel}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="sp-nh sp-nh2">
              <button type="button" className="ib-iconbtn sp-back" aria-label={W.back} onClick={() => setStep(1)} data-super-back="">
                <Icon name="chevL" size={16} />
              </button>
              <div className="sp-nh-main">
                <div className="sp-nh-title">
                  {draft.app ? <span className="sp-icon sp-app-icon"><SuperMark toolkit={draft.app.slug} name={draft.app.name} logo={logoKnown(apps, draft.app.slug)} size={20} /></span> : draft.local ? <span className="sp-icon sp-app-icon"><Icon name="terminal" size={20} /></span> : <SuperIconMenu icon={draft.icon} set={(icon) => set({ icon })} portal={portal} size={20} />}
                  <input id={`${id}-t`} className="sp-name sp-name-new" value={draft.name} maxLength={80} aria-label={W.nameLabel} onChange={(e) => set({ name: e.target.value })} data-super-name="" />
                </div>
                {draft.app ? <AppLine app={draft.app} connected={connectionOf(apps.find((a) => a.slug === draft.app!.slug))} /> : !draft.local && <SuperGitHubLine github={github} record={null} />}
              </div>
              {close}
            </div>
            <div className="sp-nb">
              <NewSuperRows draft={draft} set={set} popup={{ portal, phone }} />
              {error && (
                <p className="sp-err" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="sp-nf">
              <span className="sp-sp" />
              {!phone && (
                <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
                  {W.cancel}
                </button>
              )}
              <button type="button" className="ib-btn ib-pri" disabled={busy || held} onClick={() => void start()} data-super-save="">
                {W.start}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** A Composio app as a source card: its mark, its name and one line (cut with "…"). */
function AppCard({ app, pick }: { app: InboxComposioToolkit; pick: () => void }) {
  return (
    <button type="button" className="sp-src" onClick={pick} data-super-source={`app:${app.slug}`} data-super-pick={`app:${app.slug}`}>
      <span className="sp-src-mk" aria-hidden="true">
        <SuperMark toolkit={app.slug} name={app.name} logo={!!app.logo} size={22} />
      </span>
      <span className="sp-src-t">
        <b>{app.name}</b>
        <span>{app.description ?? ''}</span>
      </span>
    </button>
  );
}

/** "Any app": one field, and the apps whose name has its words (the server's search, connected first), as cards. */
function AnyAppSearch({ pick, back, keyRemoved }: { pick: (app: InboxComposioToolkit) => void; back: () => void; keyRemoved: () => void }) {
  const [q, setQ] = useState('');
  const [removeError, setRemoveError] = useState<string | null>(null);
  const removeKey = () =>
    saveComposioKey(null).then(keyRemoved, (e) => setRemoveError(superErrorWords(e)));
  const [found, setFound] = useState<{ q: string; apps: InboxComposioToolkit[] } | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      readComposioApps(9, q).then(
        (apps) => live && setFound({ q, apps }),
        () => live && setFound({ q, apps: [] }),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return (
    <>
      <div className="sp-find">
        <button type="button" className="ib-iconbtn" aria-label={W.back} onClick={back} data-super-any-back="">
          <Icon name="chevL" size={16} />
        </button>
        <input className="sp-find-in" type="search" value={q} autoFocus placeholder={W.anyAppSearch} aria-label={W.anyAppSearch} onChange={(e) => setQ(e.target.value)} data-super-app-search="" />
      </div>
      <div className="sp-srcs">
        {(found?.apps ?? []).map((app) => (
          <AppCard key={app.slug} app={app} pick={() => pick(app)} />
        ))}
      </div>
      {found && found.q === q && found.apps.length === 0 && <p className="sp-note">{W.anyAppNone}</p>}
      {/* Another computer's key is removed there: a key never crosses computers. */}
      {!superDialogMachine() && (
        <div className="sp-key-off">
          {removeError && <span className="sp-note" role="alert">{removeError}</span>}
          <button type="button" className="ib-btn" onClick={() => void removeKey()} data-super-key-remove="">
            {W.composioKeyRemove}
          </button>
        </div>
      )}
    </>
  );
}
