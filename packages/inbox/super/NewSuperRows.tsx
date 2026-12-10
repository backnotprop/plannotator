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
import { useId, useState, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxSuperGrouping } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { SUPER_ICONS, SuperMark, superSourceName } from './rowLook';
import { trySuperFilters } from './superStore';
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
}

/** The repos with the field's text added, as the server would read them. */
const reposWithPending = (draft: SuperDraft): string[] => [...new Set([...draft.repos, ...reposOf(draft.pending)])];

/**
 * What is wrong with the field's text (the server's rule), or null: while it is wrong, Start watching, Save and Try it
 * wait, so a typed "harbor" never goes out as no repos at all (every repo).
 */
export const pendingProblem = (draft: SuperDraft): string | null => (reposOf(draft.pending).length === 0 ? null : reposProblem(reposWithPending(draft)));

/** The draft with the field's text added to the repos (a press of Start watching, Save or Try it adds it first). */
export const withPendingAdded = (draft: SuperDraft): SuperDraft => (reposOf(draft.pending).length === 0 ? draft : { ...draft, repos: reposWithPending(draft), pending: '', pendingProblem: null });

export const superInputOfDraft = (draft: SuperDraft) => superInputOf({ ...draft, repos: reposWithPending(draft).join(' ') });

type Popup = { portal: HTMLElement | null; phone: boolean };

/** A row's value: quiet words and a chevron; the menu opens under it. */
function ValueMenu({ text, labelledBy, kind, wide, popup, children }: { text: ReactNode; labelledBy: string; kind: string; wide?: boolean; popup: Popup; children: ReactNode }) {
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
export function NewSuperRows({ draft, set, popup, tryIt: withTry = true }: { draft: SuperDraft; set: (change: Partial<SuperDraft>) => void; popup: Popup; tryIt?: boolean }) {
  const ids = useId();
  // A try's matches are for the filters it ran with (`key`): changing them puts the hint back.
  const key = JSON.stringify(superInputOfDraft(draft).triggers);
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
  const toggle = (reason: string) => set({ reasons: draft.reasons.includes(reason) ? draft.reasons.filter((r) => r !== reason) : [...draft.reasons, reason] });
  // A grouping the menu does not offer (per_entity, set by an agent or the API) shows its own words, not the first choice's.
  const groupingText = SUPER_GROUPINGS.find((g) => g.value === draft.grouping)?.label ?? W.groupingSays[draft.grouping] ?? SUPER_GROUPINGS[0]!.label;
  return (
    <div className="sp-rows">
      <span className="sp-rl" id={`${ids}-m`}>
        {W.mode}
      </span>
      <div className="sp-rv">
        <ValueMenu text={W.modeEvery} labelledBy={`${ids}-m`} kind="mode" wide popup={popup}>
          <Menu.RadioGroup value="every">
            <Menu.RadioItem value="every" closeOnClick className="ib-pmi sp-mi" data-super-mode-pick="every">
              <ItemWords label={W.modeEvery} what={W.modeEveryWhat} />
              <Tick on />
            </Menu.RadioItem>
            <Menu.RadioItem value="agent" disabled className="ib-pmi sp-mi" data-super-mode-pick="agent">
              <ItemWords label={W.modeAgent} what={W.modeAgentWhat} />
              <Tick on={false} />
            </Menu.RadioItem>
          </Menu.RadioGroup>
        </ValueMenu>
      </div>
      <span className="sp-rl" id={`${ids}-r`}>
        {W.repos}
      </span>
      <div className="sp-rv">
        <Repos draft={draft} set={set} labelledBy={`${ids}-r`} popup={popup} />
      </div>
      <span className="sp-rl" id={`${ids}-l`}>
        {W.listenFor}
      </span>
      <div className="sp-rv">
        <ValueMenu text={reasonsSaid(draft.reasons)} labelledBy={`${ids}-l`} kind="listen" popup={popup}>
          {SUPER_REASONS.map((r) => {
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
        </ValueMenu>
      </div>
      <span className="sp-rl" id={`${ids}-g`}>
        {W.groupInto}
      </span>
      <div className="sp-rv">
        <ValueMenu text={groupingText} labelledBy={`${ids}-g`} kind="group" wide popup={popup}>
          <Menu.RadioGroup value={draft.grouping} onValueChange={(value: InboxSuperGrouping) => set({ grouping: value })}>
            {SUPER_GROUPINGS.map((g) => (
              <Menu.RadioItem key={g.value} value={g.value} closeOnClick className="ib-pmi sp-mi" data-super-grouping={g.value}>
                <ItemWords label={g.label} what={g.what} />
                <Tick on={g.value === draft.grouping} />
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </ValueMenu>
      </div>
      {withTry && (
      <div className="sp-rv sp-try">
        <span className="sp-try-line">
          <button type="button" className="ib-btn sp-try-btn" disabled={tried?.state === 'loading' || pendingProblem(draft) !== null} onClick={() => void tryIt()} data-super-try="">
            <Icon name="play" size={13} />
            {W.tryIt}
          </button>
          {!tried && <span className="sp-hint">{W.tryHint}</span>}
        </span>
        {tried && <TriedList tried={tried} />}
      </div>
      )}
    </div>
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
