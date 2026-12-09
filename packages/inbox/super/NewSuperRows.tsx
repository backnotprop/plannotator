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
import type { InboxSuperGrouping } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { SUPER_ICONS, SuperMark, superSourceName } from './rowLook';
import { trySuperFilters } from './superStore';
import { reasonsSaid, reposOf, SUPER_GROUPINGS, SUPER_REASONS, superErrorWords, superInputOf } from './superInput';
import { reposProblem } from './githubWords';
import { TriedList, type Tried } from './SuperGitHubLine';
import { SUPER_WORDS as W } from './words';

/** What the second step holds until Start watching. */
export interface SuperDraft {
  name: string;
  icon: string;
  repos: readonly string[];
  reasons: readonly string[];
  grouping: InboxSuperGrouping;
}

export const superInputOfDraft = (draft: SuperDraft) => superInputOf({ ...draft, repos: draft.repos.join(' ') });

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
    <span>{what}</span>
  </span>
);
const Tick = ({ on }: { on: boolean }) => <span className="sp-tick">{on && <Icon name="check" size={15} />}</span>;

export function NewSuperRows({ draft, set, popup }: { draft: SuperDraft; set: (change: Partial<SuperDraft>) => void; popup: Popup }) {
  const ids = useId();
  const [tried, setTried] = useState<Tried | null>(null);
  // A try's matches are for the filters it ran with: changing them puts the hint back.
  useEffect(() => setTried(null), [draft.repos, draft.reasons]);
  const tryIt = async () => {
    setTried({ state: 'loading' });
    try {
      setTried({ state: 'done', result: await trySuperFilters(superInputOfDraft(draft)) });
    } catch (error) {
      setTried({ state: 'error', words: superErrorWords(error) });
    }
  };
  const toggle = (reason: string) => set({ reasons: draft.reasons.includes(reason) ? draft.reasons.filter((r) => r !== reason) : [...draft.reasons, reason] });
  const grouping = SUPER_GROUPINGS.find((g) => g.value === draft.grouping) ?? SUPER_GROUPINGS[0]!;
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
        <Repos repos={draft.repos} set={(repos) => set({ repos })} labelledBy={`${ids}-r`} popup={popup} />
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
        <ValueMenu text={grouping.label} labelledBy={`${ids}-g`} kind="group" wide popup={popup}>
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
      <div className="sp-rv sp-try">
        <span className="sp-try-line">
          <button type="button" className="ib-btn sp-try-btn" disabled={tried?.state === 'loading'} onClick={() => void tryIt()} data-super-try="">
            <Icon name="play" size={13} />
            {W.tryIt}
          </button>
          {!tried && <span className="sp-hint">{W.tryHint}</span>}
        </span>
        {tried && <TriedList tried={tried} />}
      </div>
    </div>
  );
}

/** The repos: each one a button whose menu removes it; "Add a repo" turns into a field (Enter adds, Escape drops it). */
function Repos({ repos, set, labelledBy, popup }: { repos: readonly string[]; set: (repos: readonly string[]) => void; labelledBy: string; popup: Popup }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const add = () => {
    const more = reposOf(text);
    if (more.length === 0) {
      setAdding(false);
      setProblem(null);
      return;
    }
    const all = [...new Set([...repos, ...more])];
    const wrong = reposProblem(all);
    if (wrong) return setProblem(wrong);
    set(all);
    setText('');
    setProblem(null);
    setAdding(false);
  };
  return (
    <div className="sp-repos" role="group" aria-labelledby={labelledBy}>
      {repos.length === 0 && !adding && <span className="sp-all">{W.allRepos}</span>}
      {repos.map((repo) => (
        <ValueMenu key={repo} text={<span className="sp-mono">{repo}</span>} labelledBy={labelledBy} kind="repo" popup={popup}>
          <Menu.Item className="ib-pmi" label={W.removeRepo(repo)} onClick={() => set(repos.filter((r) => r !== repo))} data-super-repo-remove={repo}>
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
          onChange={(e) => {
            setText(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            } else if (e.key === 'Escape') {
              // Drops the field, not the dialog.
              e.preventDefault();
              e.stopPropagation();
              setText('');
              setProblem(null);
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
