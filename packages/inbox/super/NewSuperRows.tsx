/**
 * New super thread, second step (NewSuperThread.tsx): one row per setting, a label on the left and the value as a
 * quiet text button with a chevron that opens the window's ordinary menu (`ib-pm`): Mode (one tick; An agent curates
 * shown and never pickable), Repos (each repo a button whose menu removes it, then "Add a repo"), Listen for (a
 * checkbox per GitHub notification kind; none ticked is every notification), Group into (one tick, with what each
 * does). Then "Try it": the filters as they stand against GitHub's last day (`POST /api/inbox/super/try`), the matches
 * listed where its hint was. Nothing here writes; Start watching (the dialog's foot) sends the draft.
 *
 * The icon menu (`SuperIconMenu`) is the dialog head's, shared with an existing super thread's settings.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxComposioTriggerType, InboxSuperComposioTrigger, InboxSuperGrouping } from '@plannotator/core/inbox-types';
import { readComposioTriggers } from './composioApps';
import { Icon } from '../icons';
import { SUPER_ICONS, SuperMark, superSourceName } from './rowLook';
import { trySuperFilters, useSuperSources, type SuperInput } from './superStore';
import { useSuperDialogMachine } from './dialogState';
import { curateInputOf, readerReady, type CurateReaderState, type ReaderPick } from './curateApi';
import { BringMeValue, RunsAsValue } from './CurateRows';
import { FocusApps } from './FocusApps';
import { reasonsSaid, reposOf, SUPER_GROUPINGS, SUPER_REASONS, superErrorWords, superInputOf } from './superInput';
import { reposProblem } from './githubWords';
import { TriedList, type Tried } from './SuperGitHubLine';
import { SUPER_WORDS as W } from './words';

/** What the second step (and an existing super thread's settings) holds until Start watching or Save. */
export interface SuperDraft {
  name: string;
  icon: string;
  repos: readonly string[];
  reasons: readonly string[];
  grouping: InboxSuperGrouping;
  /** "Add a repo"'s field as typed and not added yet, and the problem it said when the person left it (or null). */
  pending: string;
  pendingProblem: string | null;
  /** The mode, and with "An agent curates" (CurateRows.tsx) who reads the events and the person's "Bring me" words. */
  reach: 'every' | 'needs_me';
  reader: ReaderPick | null;
  prompt: string;
  /** A Composio app (null: GitHub): Listen for offers its own triggers (their slugs in `reasons`), and there is no Repos row. */
  app: { slug: string; name: string } | null;
  /** An existing app super thread's trigger as saved: what the dialog does not show (`config`, `filters`, ...) goes back with Save. */
  appTrigger?: InboxSuperComposioTrigger;
  /**
   * "Check on a schedule" (Listen for's "On a schedule" group): an agent (`reader`, a new one each check) looks every
   * `every` minutes at `what`, the person's words, and posts only what is new or strange. Null: it listens for events.
   */
  watch?: { every: number; what: string } | null;
  /** A watch of something on this computer, no app and not GitHub ("On this computer"): Listen for offers only the schedule. */
  local?: true;
  /** "Focused on" (FocusApps.tsx): the apps added beside the source's, which its agent is told of. */
  apps?: readonly { slug: string; name: string }[];
}

/** The intervals Listen for's "On a schedule" offers; 10 is the default. */
export const WATCH_EVERY: readonly number[] = [5, 10, 30, 60];

/** An app's super thread listens for at least one of its triggers (the server needs one), or checks on a schedule. */
export const appHeld = (draft: SuperDraft): boolean => draft.app !== null && draft.reasons.length === 0 && !draft.watch;

/** A watch waits for its words and for who checks. */
export const watchHeld = (draft: SuperDraft): boolean => !!draft.watch && (!draft.watch.what.trim() || !readerReady(draft.reader));

/** The agent mode waits for both of its rows: Runs as chosen, and Bring me said. */
export const curateHeld = (draft: SuperDraft): boolean => draft.reach === 'needs_me' && (!readerReady(draft.reader) || !draft.prompt.trim());

/** The repos with the field's text added, as the server would read them. */
const reposWithPending = (draft: SuperDraft): string[] => [...new Set([...draft.repos, ...reposOf(draft.pending)])];

/**
 * What is wrong with the field's text (the server's rule), or null: while it is wrong, Start watching, Save and Try it
 * wait, so a typed "harbor" never goes out as no repos at all (every repo).
 */
export const pendingProblem = (draft: SuperDraft): string | null => (reposOf(draft.pending).length === 0 ? null : reposProblem(reposWithPending(draft)));

/** The draft with the field's text added to the repos (a press of Start watching, Save or Try it adds it first). */
export const withPendingAdded = (draft: SuperDraft): SuperDraft => (reposOf(draft.pending).length === 0 ? draft : { ...draft, repos: reposWithPending(draft), pending: '', pendingProblem: null });

/** `clear` (a Save): a model or effort set back to the default is sent as "" (curateApi.ts `curateInputOf`). */
export const superInputOfDraft = (draft: SuperDraft, clear = false): SuperInput => {
  const apps = (draft.apps ?? []).map((a) => ({ toolkit: a.slug, toolkit_name: a.name }));
  const github = { ...superInputOf({ ...draft, repos: reposWithPending(draft).join(' ') }), ...(apps.length || clear ? { apps } : {}) };
  if (draft.watch) {
    const by = draft.reader?.kind === 'new' ? draft.reader : null;
    const trigger = { kind: 'watch' as const, what: draft.watch.what.trim(), every_minutes: draft.watch.every, ...(draft.app ? { toolkit: draft.app.slug, toolkit_name: draft.app.name } : {}) };
    return { ...github, triggers: [trigger], reach: 'every', ...(by ? { agent: by.agent, ...(by.model || clear ? { model: by.model ?? '' } : {}), ...(by.effort || clear ? { effort: by.effort ?? '' } : {}) } : {}) };
  }
  const kept = draft.app && draft.appTrigger?.toolkit === draft.app.slug ? draft.appTrigger : {};
  const input: SuperInput = draft.app ? { ...github, triggers: [{ ...kept, kind: 'composio', toolkit: draft.app.slug, toolkit_name: draft.app.name, triggers: [...draft.reasons] }] } : github;
  return draft.reach === 'needs_me' && readerReady(draft.reader) ? { ...input, ...curateInputOf(draft.reader, draft.prompt, clear) } : input;
};

export type Popup = { portal: HTMLElement | null; phone: boolean };

/** A row's value: quiet words and a chevron; the menu opens under it. */
export function ValueMenu({ text, labelledBy, kind, wide, popup, children }: { text: ReactNode; labelledBy: string; kind: string; wide?: boolean; popup: Popup; children: ReactNode }) {
  const valueId = useId();
  return (
    <Menu.Root>
      <Menu.Trigger className="sp-pv" aria-labelledby={`${labelledBy} ${valueId}`} data-super-value={kind}>
        <span className="sp-pv-t" id={valueId}>
          {text}
        </span>
        <Icon name="chevD" size={12} />
      </Menu.Trigger>
      <Menu.Portal container={popup.portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4} data-phone={popup.phone ? '' : undefined}>
          <Menu.Popup className={wide ? 'ib-pm sp-pm sp-pm-wide' : 'ib-pm sp-pm'} data-super-menu={kind}>
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const ItemWords = ({ label, what }: { label: string; what: string }) => (
  <span className="sp-mi-t">
    <span>{label}</span>
    <span className="sp-mi-w">{what}</span>
  </span>
);
const Tick = ({ on }: { on: boolean }) => <span className="sp-tick">{on && <Icon name="check" size={15} />}</span>;

/**
 * `tryIt`: the Try it row (the new-thread dialog's); an existing super thread's settings have the connection line's
 * Try it instead (SuperGitHubLine.tsx), so it is drawn once.
 */
export function NewSuperRows({ draft, set, popup, tryIt: withTry = true, readerState = null, after }: { draft: SuperDraft; set: (change: Partial<SuperDraft>) => void; popup: Popup; tryIt?: boolean; readerState?: CurateReaderState | null; after?: ReactNode }) {
  const ids = useId();
  const { curate } = useSuperSources(useSuperDialogMachine());
  const agentMode = draft.reach === 'needs_me';
  // A try's matches are for the filters and mode it ran with (`key`): changing them puts the hint back.
  const key = JSON.stringify([draft.reach, superInputOfDraft(draft).triggers]);
  const [tries, setTries] = useState<{ key: string; tried: Tried } | null>(null);
  const tried = tries?.key === key ? tries.tried : null;
  const tryIt = async () => {
    const sent = withPendingAdded(draft);
    const setTried = (next: Tried) => setTries({ key, tried: next });
    setTried({ state: 'loading' });
    if (sent !== draft) set({ repos: sent.repos, pending: '', pendingProblem: null });
    try {
      setTried({ state: 'done', result: await trySuperFilters(superInputOfDraft(sent)) });
    } catch (error) {
      setTried({ state: 'error', words: superErrorWords(error) });
    }
  };
  // Ticking an event to listen for leaves the schedule; picking a schedule leaves the events.
  const toggle = (reason: string) => set({ watch: null, reasons: draft.reasons.includes(reason) ? draft.reasons.filter((r) => r !== reason) : [...draft.reasons, reason] });
  const watching = !!draft.watch;
  const every = (minutes: number) => set({ watch: { every: minutes, what: draft.watch?.what ?? '' }, reasons: [], reach: 'every', ...(watching ? {} : { grouping: 'rolling', reader: null }) });
  // An app's items are its own (an issue, a ticket, a payment), not GitHub's PRs: "One per item".
  const groupings = draft.app ? SUPER_GROUPINGS.map((g) => (g.value === 'per_item' ? { ...g, label: W.perItemApp, what: W.perItemAppWhat } : g)) : SUPER_GROUPINGS;
  // A grouping the menu does not offer (per_entity, set by an agent or the API) shows its own words, not the first choice's.
  const groupingText = groupings.find((g) => g.value === draft.grouping)?.label ?? W.groupingSays[draft.grouping] ?? groupings[0]!.label;
  return (
    <div className="sp-rows">
      {!watching && (
      <>
      <span className="sp-rl" id={`${ids}-m`}>
        {W.mode}
      </span>
      <div className="sp-rv">
        <ValueMenu text={agentMode ? W.modeAgent : W.modeEvery} labelledBy={`${ids}-m`} kind="mode" wide popup={popup}>
          <Menu.RadioGroup value={agentMode ? 'agent' : 'every'} onValueChange={(value: string) => set({ reach: value === 'agent' && curate ? 'needs_me' : 'every' })}>
            <Menu.RadioItem value="every" closeOnClick className="ib-pmi sp-mi" data-super-mode-pick="every">
              <ItemWords label={W.modeEvery} what={W.modeEveryWhat} />
              <Tick on={!agentMode} />
            </Menu.RadioItem>
            <Menu.RadioItem value="agent" disabled={!curate} closeOnClick className="ib-pmi sp-mi" data-super-mode-pick="agent">
              <ItemWords label={W.modeAgent} what={curate ? W.modeAgentWhatOn : W.modeAgentWhat} />
              <Tick on={agentMode} />
            </Menu.RadioItem>
          </Menu.RadioGroup>
        </ValueMenu>
      </div>
      </>
      )}
      {!draft.app && !watching && (
        <>
          <span className="sp-rl" id={`${ids}-r`}>
            {W.repos}
          </span>
          <div className="sp-rv">
            <Repos draft={draft} set={set} labelledBy={`${ids}-r`} popup={popup} />
          </div>
        </>
      )}
      <span className="sp-rl" id={`${ids}-l`}>
        {W.listenFor}
      </span>
      <div className="sp-rv">
        {draft.app ? (
          <AppListen slug={draft.app.slug} picked={draft.reasons} toggle={toggle} labelledBy={`${ids}-l`} popup={popup} watch={draft.watch ?? null} every={every} />
        ) : (
        <ValueMenu text={draft.watch ? W.checkEvery(draft.watch.every) : reasonsSaid(draft.reasons)} labelledBy={`${ids}-l`} kind="listen" popup={popup}>
          {!draft.local && SUPER_REASONS.map((r) => {
            const on = draft.reasons.includes(r.value);
            return (
              <Menu.CheckboxItem key={r.value} checked={on} onCheckedChange={() => toggle(r.value)} closeOnClick={false} className="ib-pmi sp-mi" data-super-reason={r.value}>
                <span className="sp-box" data-on={on ? '' : undefined} aria-hidden="true">
                  {on && <Icon name="check" size={11} />}
                </span>
                <ItemWords label={r.label} what={r.what} />
              </Menu.CheckboxItem>
            );
          })}
          {!draft.local && <Menu.Separator className="ib-pm-sep" />}
          <ScheduleItems watch={draft.watch ?? null} every={every} />
        </ValueMenu>
        )}
      </div>
      {(watching || agentMode) && (
        <>
          <span className="sp-rl sp-rl-top sp-rl-apps" id={`${ids}-f`}>
            {W.focusedOn}
          </span>
          <div className="sp-rv">
            <FocusApps draft={draft} set={set} labelledBy={`${ids}-f`} popup={popup} />
          </div>
        </>
      )}
      {draft.watch && (
        <>
          <span className="sp-rl sp-rl-top" id={`${ids}-w`}>
            {W.watchFor}
          </span>
          <div className="sp-rv">
            <BringMeValue watch text={draft.watch.what} set={(what) => set({ watch: { every: draft.watch!.every, what } })} labelledBy={`${ids}-w`} />
          </div>
          <span className="sp-rl" id={`${ids}-a`}>
            {W.runsAs}
          </span>
          <div className="sp-rv">
            <RunsAsValue watch pick={draft.reader} set={(reader) => set({ reader })} popup={popup} labelledBy={`${ids}-a`} />
          </div>
        </>
      )}
      {agentMode && !watching && (
        <>
          <span className="sp-rl" id={`${ids}-a`}>
            {W.runsAs}
          </span>
          <div className="sp-rv">
            <RunsAsValue pick={draft.reader} set={(reader) => set({ reader })} popup={popup} labelledBy={`${ids}-a`} state={readerState} />
          </div>
          <span className="sp-rl sp-rl-top" id={`${ids}-b`}>
            {W.bringMe}
          </span>
          <div className="sp-rv">
            <BringMeValue text={draft.prompt} set={(prompt) => set({ prompt })} labelledBy={`${ids}-b`} />
          </div>
        </>
      )}
      {!watching && (
        <>
          <span className="sp-rl" id={`${ids}-g`}>
            {W.groupInto}
          </span>
          <div className="sp-rv">
            <ValueMenu text={groupingText} labelledBy={`${ids}-g`} kind="group" wide popup={popup}>
              <Menu.RadioGroup value={draft.grouping} onValueChange={(value: InboxSuperGrouping) => set({ grouping: value })}>
                {groupings.map((g) => (
                  <Menu.RadioItem key={g.value} value={g.value} closeOnClick className="ib-pmi sp-mi" data-super-grouping={g.value}>
                    <ItemWords label={g.label} what={g.what} />
                    <Tick on={g.value === draft.grouping} />
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </ValueMenu>
          </div>
        </>
      )}
      {after}
      {withTry && watching && (
        <div className="sp-rv sp-try">
          <span className="sp-hint" data-super-watch-hint="">
            {W.watchHint}
          </span>
        </div>
      )}
      {withTry && !watching && (
      <div className="sp-rv sp-try">
        <span className="sp-try-line">
          <button type="button" className="ib-btn sp-try-btn" disabled={tried?.state === 'loading' || pendingProblem(draft) !== null || appHeld(draft)} onClick={() => void tryIt()} data-super-try="">
            <Icon name="play" size={13} />
            {W.tryIt}
          </button>
          {!tried && <span className="sp-hint">{draft.app ? W.tryHintApp : agentMode ? W.tryHintAgent : W.tryHint}</span>}
        </span>
        {tried && <TriedList tried={tried} source={draft.app?.name ?? 'GitHub'} />}
      </div>
      )}
    </div>
  );
}

/** "On a schedule": one tick per interval; picking one makes the super thread a watch. */
function ScheduleItems({ watch, every }: { watch: { every: number } | null; every: (minutes: number) => void }) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="ib-pm-glabel">{W.onSchedule}</Menu.GroupLabel>
      {WATCH_EVERY.map((minutes) => (
        <Menu.Item key={minutes} className="ib-pmi sp-mi" label={W.checkEvery(minutes)} onClick={() => every(minutes)} data-super-every={minutes}>
          <span className="ib-pmi-l">{W.checkEvery(minutes)}</span>
          <Tick on={watch?.every === minutes} />
        </Menu.Item>
      ))}
    </Menu.Group>
  );
}

/**
 * Listen for, for a Composio app: its own triggers (read once per app), a checkbox each, then "On a schedule"; none
 * picked holds Start. An app with no triggers offers only the schedule, and starts on it (`every`, the default).
 */
function AppListen({ slug, picked, toggle, labelledBy, popup, watch, every }: { slug: string; picked: readonly string[]; toggle: (slug: string) => void; labelledBy: string; popup: Popup; watch: { every: number } | null; every: (minutes: number) => void }) {
  const [read, setRead] = useState<{ slug: string; triggers: InboxComposioTriggerType[] | null } | null>(null);
  useEffect(() => {
    let live = true;
    readComposioTriggers(slug).then(
      (triggers) => live && setRead({ slug, triggers }),
      () => live && setRead({ slug, triggers: null }),
    );
    return () => {
      live = false;
    };
  }, [slug]);
  const triggers = read?.slug === slug ? read.triggers : [];
  // No triggers to push events: checking on a schedule is what Listen for becomes.
  const none = read?.slug === slug && read.triggers?.length === 0;
  useEffect(() => {
    if (none && !watch) every(WATCH_EVERY[1]!);
  }, [none, watch, every]);
  if (triggers === null && !watch) return <span className="sp-note">{W.appTriggersUnread}</span>;
  const names = (triggers ?? []).filter((t) => picked.includes(t.slug)).map((t) => t.name);
  return (
    <ValueMenu text={watch ? W.checkEvery(watch.every) : names.length ? names.join(', ') : W.appListenPick} labelledBy={labelledBy} kind="listen" wide popup={popup}>
      {(triggers ?? []).map((t) => {
        const on = picked.includes(t.slug);
        return (
          <Menu.CheckboxItem key={t.slug} checked={on} onCheckedChange={() => toggle(t.slug)} closeOnClick={false} className="ib-pmi sp-mi" data-super-reason={t.slug}>
            <span className="sp-box" data-on={on ? '' : undefined} aria-hidden="true">
              {on && <Icon name="check" size={11} />}
            </span>
            <ItemWords label={t.name} what={t.description ?? ''} />
          </Menu.CheckboxItem>
        );
      })}
      {(triggers ?? []).length > 0 && <Menu.Separator className="ib-pm-sep" />}
      <ScheduleItems watch={watch} every={every} />
    </ValueMenu>
  );
}

/**
 * The repos: each one a button whose menu removes it; "Add a repo" turns into a field (Enter adds, Escape drops it).
 * The field's text and its problem are the draft's (`pending`), so the dialog's foot waits while the text is wrong.
 */
function Repos({ draft, set, labelledBy, popup }: { draft: SuperDraft; set: (change: Partial<SuperDraft>) => void; labelledBy: string; popup: Popup }) {
  const { repos, pending: text, pendingProblem: problem } = draft;
  const [opened, setAdding] = useState(false);
  // Text not added yet keeps the field open (Back and again, or a refusal).
  const adding = opened || text !== '';
  const add = () => {
    if (reposOf(text).length === 0) {
      setAdding(false);
      set({ pending: '', pendingProblem: null });
      return;
    }
    const wrong = pendingProblem(draft);
    if (wrong) return set({ pendingProblem: wrong });
    set({ repos: withPendingAdded(draft).repos, pending: '', pendingProblem: null });
    setAdding(false);
  };
  return (
    <div className="sp-repos" role="group" aria-labelledby={labelledBy}>
      {repos.length === 0 && !adding && <span className="sp-all">{W.allRepos}</span>}
      {repos.map((repo) => (
        <ValueMenu key={repo} text={<span className="sp-mono">{repo}</span>} labelledBy={labelledBy} kind="repo" popup={popup}>
          <Menu.Item className="ib-pmi" label={W.removeRepo(repo)} onClick={() => set({ repos: repos.filter((r) => r !== repo) })} data-super-repo-remove={repo}>
            <Icon name="x" size={14} />
            {W.removeRepo(repo)}
          </Menu.Item>
        </ValueMenu>
      ))}
      {adding ? (
        <input
          className="sp-repo-in sp-mono"
          autoFocus
          value={text}
          placeholder={W.repoPlaceholder}
          aria-label={W.addRepo}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => set({ pending: e.target.value, pendingProblem: null })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            } else if (e.key === 'Escape') {
              // Drops the field, not the dialog.
              e.preventDefault();
              e.stopPropagation();
              set({ pending: '', pendingProblem: null });
              setAdding(false);
            }
          }}
          onBlur={add}
          data-super-repo-input=""
        />
      ) : (
        <button type="button" className="sp-pv sp-quiet" onClick={() => setAdding(true)} data-super-add-repo="">
          <Icon name="plus" size={12} />
          {W.addRepo}
        </button>
      )}
      {problem && (
        <span className="sp-note sp-bad" data-super-repos-problem="">
          {problem}
        </span>
      )}
    </div>
  );
}

/** The head's mark: the source's logo (or the icon picked) and a chevron; its menu picks another icon. */
export function SuperIconMenu({ icon, set, portal, size = 18 }: { icon: string; set: (icon: string) => void; portal: HTMLElement | null; size?: number }) {
  return (
    <Menu.Root>
      <Menu.Trigger className="sp-icon" aria-label={W.iconLabel} data-super-icon="">
        <SuperMark source="github" icon={icon} size={size} />
        <Icon name="chevD" size={12} />
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" sideOffset={4} align="start">
          <Menu.Popup className="ib-pm sp-icons" aria-label={W.iconLabel}>
            {SUPER_ICONS.map((name) => (
              <Menu.Item key={name} className="ib-pmi sp-icon-o" label={superSourceName(name) ?? name} aria-label={superSourceName(name) ?? name} data-on={icon === name ? '' : undefined} data-super-icon-pick={name} onClick={() => set(name)}>
                <SuperMark source={name} size={16} />
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
