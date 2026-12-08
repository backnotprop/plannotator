/**
 * New super thread, and a super thread's settings (Step 1: GitHub, every event, no AI). One dialog in the house frame
 * (components/Updates.tsx `Modal`), never a pane. Ways in: the sidebar group's "+", a super thread's top line in its
 * thread, a row's ⋯ (dialogState.ts).
 *
 * New, first step: the two kinds said in two quiet lines (Every event; An agent decides, coming later: the server
 * refuses `reach: needs_me` in Step 1, so it is words, never a choice), then "Start from one of your sources" with
 * GitHub alone (nothing is offered that does nothing), then the ready-made starters (GitHub settings filled in). The
 * title's "?" Tip says what a super thread is. Settings: name and icon, the GitHub connection in one line, what to
 * watch (repos, which notifications), Threads (one per PR or issue, one for all, one per day), and, once it exists,
 * its recent events and the ⋯ (Pause or Turn on, Delete: no confirmation).
 */
import { useEffect, useId, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxSuperGrouping, InboxSuperQuietItem } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { Modal } from '../components/Updates';
import { relativeTime, relativeWords } from '../relativeTime';
import { SUPER_ICONS, SuperMark, superSourceName } from './rowLook';
import { useSuperOn } from './superOn';
import { closeSuperDialog, useSuperDialogAsk, type SuperDialogAsk } from './dialogState';
import { createSuperThread, deleteSuperThread, readSuperEvents, saveSuperThread, turnSuperThread, useSuperRecord, useSuperThreads, type SuperGitHub, type SuperRecord } from './superStore';
import { reposOf, SUPER_STARTERS, superErrorWords, superInputOf } from './superInput';
import { reposProblem } from './githubWords';
import { SuperGitHubLine } from './SuperGitHubLine';
import { SUPER_WORDS as W } from './words';

/** App mounts this once: nothing while the switch is off or no dialog is asked for. */
export function SuperDialogHost() {
  const on = useSuperOn();
  const ask = useSuperDialogAsk();
  if (!on || !ask) return null;
  return <SuperDialog key={ask.kind === 'edit' ? ask.id : 'new'} ask={ask} />;
}

const REASONS: readonly { value: string; label: string }[] = [
  { value: 'review_requested', label: W.reasonReview },
  { value: 'mention', label: W.reasonMention },
  { value: 'assign', label: W.reasonAssign },
  { value: 'author', label: W.reasonAuthor },
  { value: 'ci_activity', label: W.reasonChecks },
];
const GROUPINGS: readonly { value: InboxSuperGrouping; label: string }[] = [
  { value: 'per_item', label: W.perItem },
  { value: 'rolling', label: W.rolling },
  { value: 'per_day', label: W.perDay },
];

type Starter = (typeof SUPER_STARTERS)[number];

function SuperDialog({ ask }: { ask: SuperDialogAsk }) {
  const id = useId();
  const record = useSuperRecord(ask.kind === 'edit' ? ask.id : null, true);
  const { github } = useSuperThreads(true);
  // A new one starts at its sources; one being edited starts at its settings. `start`: GitHub plain, or a starter.
  const [start, setStart] = useState<Starter | 'github' | null>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const editing = ask.kind === 'edit';
  const sources = !editing && start === null;
  return (
    <Modal labelledBy={`${id}-t`} testId="super" onClose={closeSuperDialog} className="sp-dlg" initialFocus={sources ? '[data-super-source]' : '[data-super-name]'}>
      <div className="ib-dlg-in" ref={setPortal}>
        {sources ? (
          <>
            <div className="sp-head">
              <h2 id={`${id}-t`}>{W.newTitle}</h2>
              <Tip content={<span className="sp-tip">{W.about}</span>}>
                <button type="button" className="ib-iconbtn sp-about" aria-label={W.aboutLabel} data-super-about="">
                  <Icon name="question" size={15} />
                </button>
              </Tip>
            </div>
            <div className="sp-kinds" data-super-kinds="">
              <p>
                <b>{W.kindEvery}</b>: {W.kindEveryWhat}
              </p>
              <p className="sp-later" data-super-later="">
                <b>{W.kindAgent}</b>: {W.kindAgentWhat}
              </p>
            </div>
            <p className="sp-lbl">{W.sourcesTitle}</p>
            <div className="sp-sources">
              <button type="button" className="sp-source" data-super-source="github" onClick={() => setStart('github')}>
                <span className="sp-source-mk" aria-hidden="true">
                  <SuperMark source="github" size={22} />
                </span>
                <span className="sp-source-t">
                  <b>GitHub</b>
                  <span>{W.githubWhat}</span>
                </span>
              </button>
            </div>
            <p className="sp-lbl">{W.startersTitle}</p>
            <div className="sp-starters">
              {SUPER_STARTERS.map((s) => (
                <button key={s.id} type="button" className="sp-source sp-starter" data-super-starter={s.id} onClick={() => setStart(s)}>
                  <span className="sp-source-mk" aria-hidden="true">
                    <SuperMark source="github" size={16} />
                  </span>
                  <span className="sp-source-t">
                    <b>{s.name}</b>
                    <span>{s.what}</span>
                  </span>
                </button>
              ))}
            </div>
            <div className="sp-foot">
              <span className="sp-sp" />
              <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
                {W.cancel}
              </button>
            </div>
          </>
        ) : editing && !record ? (
          <p className="sp-wait" id={`${id}-t`}>
            {ask.name ?? W.loading}
          </p>
        ) : (
          <SuperSettings titleId={`${id}-t`} record={record} start={start === 'github' ? null : start} github={github} portal={portal} back={editing ? null : () => setStart(null)} />
        )}
      </div>
    </Modal>
  );
}

function SuperSettings({ titleId, record, start, github, portal, back }: { titleId: string; record: SuperRecord | null; start: Starter | null; github: SuperGitHub | null; portal: HTMLElement | null; back: (() => void) | null }) {
  const trigger = record?.triggers?.find((t) => t.kind === 'github');
  const [name, setName] = useState(record?.name ?? start?.name ?? W.defaultName);
  const [icon, setIcon] = useState<string>(record?.icon ?? 'github');
  const [repos, setRepos] = useState((trigger?.repos ?? []).join(', '));
  const [reasons, setReasons] = useState<readonly string[]>(trigger?.reasons ?? start?.reasons ?? []);
  const [grouping, setGrouping] = useState<InboxSuperGrouping>(record?.grouping ?? start?.grouping ?? 'per_item');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [name, repos, reasons, grouping, icon]);
  const run = async (work: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    try {
      await work();
      after?.();
    } catch (e) {
      setError(superErrorWords(e));
    } finally {
      setBusy(false);
    }
  };
  const input = () => superInputOf({ name, repos, reasons, grouping, icon });
  // The repos as typed, checked as the server checks them; a 422 on them says the same words (superErrorWords).
  const repoProblem = reposProblem(reposOf(repos));
  const save = () => run(() => (record ? saveSuperThread(record.id, input()) : createSuperThread(input())), closeSuperDialog);
  const ids = useId();
  return (
    <>
      <div className="sp-head">
        <Menu.Root>
          <Menu.Trigger className="sp-icon" aria-label={W.iconLabel} data-super-icon="">
            <SuperMark source="github" icon={icon} size={18} />
            <Icon name="chevD" size={12} />
          </Menu.Trigger>
          <Menu.Portal container={portal ?? undefined}>
            <Menu.Positioner className="ib-pm-pos" sideOffset={4} align="start">
              <Menu.Popup className="ib-pm sp-icons" aria-label={W.iconLabel}>
                {SUPER_ICONS.map((name) => (
                  <Menu.Item key={name} className="ib-pmi sp-icon-o" label={superSourceName(name) ?? name} aria-label={superSourceName(name) ?? name} data-on={icon === name ? '' : undefined} data-super-icon-pick={name} onClick={() => setIcon(name)}>
                    <SuperMark source={name} size={16} />
                  </Menu.Item>
                ))}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        <input id={titleId} className="sp-name" value={name} maxLength={80} aria-label={W.nameLabel} onChange={(e) => setName(e.target.value)} data-super-name="" />
        {record && (
          <Menu.Root>
            <Menu.Trigger className="ib-iconbtn sp-more" aria-label={W.moreLabel(record.name)} data-super-more="">
              <Icon name="dots" size={16} />
            </Menu.Trigger>
            <Menu.Portal container={portal ?? undefined}>
              <Menu.Positioner className="ib-pm-pos" sideOffset={4} align="end">
                <Menu.Popup className="ib-pm" aria-label={record.name}>
                  <Menu.Item className="ib-pmi" label={record.enabled ? W.pause : W.turnOn} data-super-act={record.enabled ? 'pause' : 'on'} onClick={() => void run(() => turnSuperThread(record.id, !record.enabled))}>
                    <Icon name={record.enabled ? 'pause' : 'play'} size={15} />
                    {record.enabled ? W.pause : W.turnOn}
                  </Menu.Item>
                  <Menu.Item className="ib-pmi" label={W.delete} data-super-act="delete" onClick={() => void run(() => deleteSuperThread(record.id), closeSuperDialog)}>
                    <Icon name="trash" size={15} />
                    {W.delete}
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        )}
      </div>
      <SuperGitHubLine github={github} record={record} />
      <div className="sp-grid">
        <label className="sp-k" htmlFor={`${ids}-r`}>
          {W.repos}
        </label>
        <div className="sp-v">
          <input
            id={`${ids}-r`}
            className="sp-in"
            value={repos}
            placeholder={W.reposHint}
            onChange={(e) => setRepos(e.target.value)}
            aria-invalid={repoProblem ? true : undefined}
            aria-describedby={repoProblem ? `${ids}-rp` : undefined}
            data-super-repos=""
          />
          {repoProblem && (
            <span className="sp-note sp-bad" id={`${ids}-rp`} data-super-repos-problem="">
              {repoProblem}
            </span>
          )}
        </div>
        <span className="sp-k" id={`${ids}-n`}>
          {W.reasons}
        </span>
        <div className="sp-v sp-chips" role="group" aria-labelledby={`${ids}-n`}>
          {REASONS.map((r) => (
            <label key={r.value} className="sp-chip" data-on={reasons.includes(r.value) ? '' : undefined}>
              <input type="checkbox" checked={reasons.includes(r.value)} onChange={() => setReasons((all) => (all.includes(r.value) ? all.filter((v) => v !== r.value) : [...all, r.value]))} data-super-reason={r.value} />
              {r.label}
            </label>
          ))}
          <span className="sp-note">{reasons.length === 0 ? W.reasonsAll : W.reasonsSome}</span>
        </div>
        <span className="sp-k" id={`${ids}-g`}>
          {W.threads}
        </span>
        <div className="sp-v">
          <span className="ib-seg" role="radiogroup" aria-labelledby={`${ids}-g`}>
            {GROUPINGS.map((g) => (
              <label key={g.value} className="ib-seg-o" data-on={grouping === g.value ? '' : undefined}>
                <input type="radio" name={`${ids}-g`} value={g.value} checked={grouping === g.value} onChange={() => setGrouping(g.value)} data-super-grouping={g.value} />
                {g.label}
              </label>
            ))}
          </span>
          <span className="sp-note">{W.groupingSays[grouping]}</span>
        </div>
        {record && <SuperRecent id={record.id} />}
      </div>
      {error && (
        <p className="sp-err" role="alert">
          {error}
        </p>
      )}
      <div className="sp-foot">
        {back && (
          <button type="button" className="ib-btn ib-ghost" onClick={back} data-super-back="">
            {W.back}
          </button>
        )}
        <span className="sp-sp" />
        <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
          {W.cancel}
        </button>
        <button type="button" className="ib-btn ib-pri" disabled={busy || !!repoProblem} onClick={() => void save()} data-super-save="">
          {record ? W.save : W.start}
        </button>
      </div>
    </>
  );
}

/** Its recent events (the server's paged read: what reached the Inbox), newest first, five at a time. */
function SuperRecent({ id }: { id: string }) {
  const ids = useId();
  const [items, setItems] = useState<readonly InboxSuperQuietItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const page = (before: string | null) =>
    readSuperEvents(id, before).then(
      (got) => {
        setItems((had) => [...(before ? (had ?? []) : []), ...got.items]);
        setNext(got.next);
      },
      () => setFailed(true),
    );
  useEffect(() => {
    void page(null);
    // One read when the settings open; "Show more" reads the next page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const now = Date.now();
  return (
    <>
      <span className="sp-k" id={`${ids}-e`}>
        {W.recent}
      </span>
      <div className="sp-v" role="group" aria-labelledby={`${ids}-e`} data-super-recent="">
        {failed ? (
          <span className="sp-note">{W.recentUnread}</span>
        ) : items === null ? null : items.length === 0 ? (
          <span className="sp-note">{W.recentNone}</span>
        ) : (
          <ul className="sp-recent">
            {items.map((item) => (
              <li key={item.id} data-super-event={item.key}>
                {item.url ? (
                  <a href={item.url} target="_blank" rel="noreferrer" dir="auto">
                    {item.title}
                  </a>
                ) : (
                  <span dir="auto">{item.title}</span>
                )}
                <time dateTime={item.at} aria-label={relativeWords(item.at, now)}>
                  {relativeTime(item.at, now)}
                </time>
              </li>
            ))}
          </ul>
        )}
        {next && !failed && (
          <button type="button" className="ib-btn ib-ghost sp-more-ev" onClick={() => void page(next)} data-super-recent-more="">
            {W.recentMore}
          </button>
        )}
      </div>
    </>
  );
}
