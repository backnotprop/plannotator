/**
 * Super threads' dialogs (Step 1: GitHub, every event, no AI), in the house frame (components/Updates.tsx `Modal`),
 * never a pane. Ways in: the sidebar group's "+" (a new one: NewSuperThread.tsx), a super thread's top line in its
 * thread or a row's ⋯ (its settings, here) (dialogState.ts).
 *
 * An existing super thread's settings: name and icon, the GitHub connection in one line, what to watch (repos, which
 * notifications), Threads (one per PR or issue, one thread for all, one per day), its recent events and the ⋯ (Pause
 * or Turn on, Delete: no confirmation).
 */
import { useEffect, useId, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxSuperGrouping, InboxSuperQuietItem } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Modal } from '../components/Updates';
import { relativeTime, relativeWords } from '../relativeTime';
import { useSuperOn } from './superOn';
import { closeSuperDialog, useSuperDialogAsk } from './dialogState';
import { deleteSuperThread, readSuperEvents, saveSuperThread, turnSuperThread, useSuperRecord, useSuperThreads, type SuperGitHub, type SuperRecord } from './superStore';
import { reposOf, SUPER_GROUPINGS, SUPER_REASONS, superErrorWords, superInputOf } from './superInput';
import { reposProblem } from './githubWords';
import { SuperGitHubLine } from './SuperGitHubLine';
import { NewSuperThread } from './NewSuperThread';
import { SuperIconMenu } from './NewSuperRows';
import { SUPER_WORDS as W } from './words';

/** App mounts this once: nothing while the switch is off or no dialog is asked for. */
export function SuperDialogHost() {
  const on = useSuperOn();
  const ask = useSuperDialogAsk();
  if (!on || !ask) return null;
  return ask.kind === 'new' ? <NewSuperThread key="new" /> : <SuperDialog key={ask.id} id={ask.id} name={ask.name} />;
}

function SuperDialog({ id: superId, name }: { id: string; name?: string }) {
  const id = useId();
  const record = useSuperRecord(superId, true);
  const { github } = useSuperThreads(true);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  return (
    <Modal labelledBy={`${id}-t`} testId="super" onClose={closeSuperDialog} className="sp-dlg" initialFocus="[data-super-name]">
      <div className="ib-dlg-in" ref={setPortal}>
        {!record ? (
          <p className="sp-wait" id={`${id}-t`}>
            {name ?? W.loading}
          </p>
        ) : (
          <SuperSettings titleId={`${id}-t`} record={record} github={github} portal={portal} />
        )}
      </div>
    </Modal>
  );
}

function SuperSettings({ titleId, record, github, portal }: { titleId: string; record: SuperRecord; github: SuperGitHub | null; portal: HTMLElement | null }) {
  const trigger = record.triggers?.find((t) => t.kind === 'github');
  const [name, setName] = useState(record.name);
  const [icon, setIcon] = useState<string>(record.icon ?? 'github');
  const [repos, setRepos] = useState((trigger?.repos ?? []).join(', '));
  const [reasons, setReasons] = useState<readonly string[]>(trigger?.reasons ?? []);
  const [grouping, setGrouping] = useState<InboxSuperGrouping>(record.grouping ?? 'per_item');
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
  const save = () => run(() => saveSuperThread(record.id, input()), closeSuperDialog);
  const ids = useId();
  return (
    <>
      <div className="sp-head">
        <SuperIconMenu icon={icon} set={setIcon} portal={portal} />
        <input id={titleId} className="sp-name" value={name} maxLength={80} aria-label={W.nameLabel} onChange={(e) => setName(e.target.value)} data-super-name="" />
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
          {SUPER_REASONS.map((r) => (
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
            {SUPER_GROUPINGS.map((g) => (
              <label key={g.value} className="ib-seg-o" data-on={grouping === g.value ? '' : undefined}>
                <input type="radio" name={`${ids}-g`} value={g.value} checked={grouping === g.value} onChange={() => setGrouping(g.value)} data-super-grouping={g.value} />
                {g.label}
              </label>
            ))}
          </span>
          <span className="sp-note">{W.groupingSays[grouping]}</span>
        </div>
        <SuperRecent id={record.id} />
      </div>
      {error && (
        <p className="sp-err" role="alert">
          {error}
        </p>
      )}
      <div className="sp-foot">
        <span className="sp-sp" />
        <button type="button" className="ib-btn" onClick={closeSuperDialog} data-super-cancel="">
          {W.cancel}
        </button>
        <button type="button" className="ib-btn ib-pri" disabled={busy || !!repoProblem} onClick={() => void save()} data-super-save="">
          {W.save}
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
