/**
 * Super threads' dialogs (Step 1: GitHub, every event, no AI), in the house frame (components/Updates.tsx `Modal`),
 * never a pane. Ways in: the sidebar group's "+" (a new one: NewSuperThread.tsx), a super thread's top line in its
 * thread or a row's ⋯ (its settings, here) (dialogState.ts).
 *
 * An existing super thread's settings, in the new one's frame and with its rows: name and icon, the GitHub connection
 * in one line (with Try it: the saved settings against GitHub), Mode, Repos, Listen for, Group into (each a value whose
 * menu changes it, NewSuperRows.tsx), its recent events and the ⋯ (Pause or Turn on, Delete: no confirmation, and the
 * window's toast has Undo, which brings it back as it was).
 */
import { useEffect, useId, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxSuperQuietItem } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { Modal } from '../components/Updates';
import { usePhone } from '../phone';
import { relativeTime, relativeWords } from '../relativeTime';
import { useSuperOn } from './superOn';
import { closeSuperDialog, useSuperDialogAsk } from './dialogState';
import { errorToast } from '../toastError';
import { deleteSuperThread, onSuperHeld, readSuperEvents, restoreSuperThread, saveSuperThread, turnSuperThread, useSuperRecord, useSuperSources, type SuperGitHub, type SuperRecord } from './superStore';
import { superErrorWords } from './superInput';
import { SuperGitHubLine } from './SuperGitHubLine';
import { NewSuperThread } from './NewSuperThread';
import { SuperRunsHere } from './SuperComputers';
import { AppLine, useAppConnected } from './AppParts';
import { SuperMark } from './rowLook';
import { appHeld, curateHeld, NewSuperRows, pendingProblem, SuperIconMenu, watchHeld, withPendingAdded, type SuperDraft } from './NewSuperRows';
import { samePick, settingsInputOf } from './settingsInput';
import { readerPickOf, readerStateOf } from './curateApi';
import { SuperLately } from './SuperLately';
import { SUPER_WORDS as W } from './words';
import type { InboxToastModel } from '../components/Toast';

/** The window's one toast (App's): a delete's Undo. */
type Toast = (toast: Omit<InboxToastModel, 'id'> | null) => void;

/** App mounts this once: nothing while the switch is off or no dialog is asked for. */
export function SuperDialogHost({ onToast }: { onToast?: Toast }) {
  const on = useSuperOn();
  const ask = useSuperDialogAsk();
  // A change held for an away computer says it waits, as a routine's does.
  useEffect(() => {
    onSuperHeld(onToast ? (cause) => onToast(errorToast(cause, '')) : null);
    return () => onSuperHeld(null);
  }, [onToast]);
  if (!on || !ask) return null;
  // Another computer picked for a new one starts it over: its sources are that computer's.
  return ask.kind === 'new' ? <NewSuperThread key={`new-${ask.machine ?? ''}`} /> : <SuperDialog key={ask.id} id={ask.id} name={ask.name} onToast={onToast} />;
}

/** The same frame as a new one's (super.css `.sp-new`: one fixed size, a sheet on a phone). */
function SuperDialog({ id: superId, name, onToast }: { id: string; name?: string; onToast?: Toast }) {
  const id = useId();
  const record = useSuperRecord(superId, true);
  const { github } = useSuperSources(record?.machine ?? null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  return (
    <Modal labelledBy={`${id}-t`} testId="super" onClose={closeSuperDialog} className="sp-new" initialFocus="[data-super-name]">
      <div className="sp-new-in" ref={setPortal} data-super-edit="">
        {!record ? (
          <div className="sp-nh">
            <p className="sp-wait" id={`${id}-t`}>
              {name ?? W.loading}
            </p>
          </div>
        ) : (
          <SuperSettings titleId={`${id}-t`} record={record} github={github} portal={portal} onToast={onToast} />
        )}
      </div>
    </Modal>
  );
}

const draftOf = (record: SuperRecord): SuperDraft => {
  const trigger = record.triggers?.find((t) => t.kind === 'github');
  const app = record.triggers?.find((t) => t.kind === 'composio');
  const watch = record.triggers?.find((t) => t.kind === 'watch');
  const apps = (record.apps ?? []).map((a) => ({ slug: a.toolkit, name: a.toolkit_name ?? a.toolkit }));
  if (watch) {
    return {
      apps,
      name: record.name,
      icon: record.icon ?? '',
      app: watch.toolkit ? { slug: watch.toolkit, name: watch.toolkit_name ?? watch.toolkit } : null,
      repos: [],
      reasons: [],
      grouping: record.grouping ?? 'rolling',
      pending: '',
      pendingProblem: null,
      reach: 'every',
      reader: { kind: 'new', agent: record.agent || 'claude-code', ...(record.model ? { model: record.model } : {}), ...(record.effort ? { effort: record.effort } : {}), folder: { scratch: true } },
      prompt: '',
      watch: { every: watch.every_minutes, what: watch.what },
      // No app: something on this computer (gh included), with no GitHub line or kinds.
      ...(watch.toolkit ? {} : { local: true as const }),
    };
  }
  return {
    apps,
    name: record.name,
    icon: record.icon ?? (app ? '' : 'github'),
    app: app ? { slug: app.toolkit, name: app.toolkit_name ?? app.toolkit } : null,
    ...(app ? { appTrigger: app } : {}),
    repos: trigger?.repos ?? [],
    reasons: app ? [...app.triggers] : (trigger?.reasons ?? []),
    grouping: record.grouping ?? 'per_item',
    pending: '',
    pendingProblem: null,
    reach: record.reach === 'needs_me' ? 'needs_me' : 'every',
    reader: readerPickOf(record),
    prompt: record.prompt ?? '',
  };
};

/**
 * Its settings: the head (the mark and its icon menu, the name, the ⋯), the connection line, then the new-thread
 * dialog's own rows (NewSuperRows.tsx: Mode, Repos, Listen for, Group into, each a value whose menu changes it) and its
 * recent events. The foot: Cancel, Save.
 */
function SuperSettings({ titleId, record, github, portal, onToast }: { titleId: string; record: SuperRecord; github: SuperGitHub | null; portal: HTMLElement | null; onToast?: Toast }) {
  const phone = usePhone();
  const [draft, setDraft] = useState<SuperDraft>(() => draftOf(record));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (change: Partial<SuperDraft>) => {
    setError(null);
    setDraft((had) => ({ ...had, ...change }));
  };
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
  // "Add a repo"'s text not added yet: a right one is added by Save, a wrong one holds Save back; a 422 on the repos
  // says the field's own words (superErrorWords).
  const held = pendingProblem(draft) !== null || appHeld(draft) || watchHeld(draft) || curateHeld(draft);
  // The reader's state is the saved one's: once another is picked, the line goes.
  const saved = readerPickOf(record);
  const readerState = samePick(draft.reader, saved) ? readerStateOf(record) : null;
  const curated = draft.reach === 'needs_me';
  // An app's line says what Composio says now (null while it reads: no line), never a "Connected" it has not checked.
  const appConnected = useAppConnected(draft.app);
  const save = () => {
    const sent = withPendingAdded(draft);
    if (sent !== draft) setDraft(sent);
    return run(() => saveSuperThread(record.id, settingsInputOf(sent, saved, record.triggers)), closeSuperDialog);
  };
  return (
    <>
      <div className="sp-nh sp-nh2">
        <div className="sp-nh-main">
          <div className="sp-nh-title">
            {draft.app ? <span className="sp-icon sp-app-icon"><SuperMark toolkit={draft.app.slug} name={draft.app.name} size={20} /></span> : draft.local && !draft.icon ? <span className="sp-icon sp-app-icon"><Icon name="terminal" size={20} /></span> : <SuperIconMenu icon={draft.icon} set={(icon) => set({ icon })} portal={portal} size={20} />}
            <input id={titleId} className="sp-name sp-name-new" value={draft.name} maxLength={80} aria-label={W.nameLabel} onChange={(e) => set({ name: e.target.value })} data-super-name="" />
          </div>
          {/* A watch has no saved filters to try: the line says the connection only. */}
          {draft.app ? <AppLine app={draft.app} connected={appConnected} /> : !draft.local && <SuperGitHubLine github={github} record={draft.watch ? null : record} />}
          <SuperRunsHere machine={record.machine ?? null} />
        </div>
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
                <Menu.Item className="ib-pmi" label={W.delete} data-super-act="delete" onClick={() => void run(() => deleteSuperThread(record.id), () => deleted(record, onToast))}>
                  <Icon name="trash" size={15} />
                  {W.delete}
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
        {phone && (
          <button type="button" className="ib-iconbtn sp-x" aria-label={W.close} onClick={closeSuperDialog} data-super-close="">
            <Icon name="x" size={18} />
          </button>
        )}
      </div>
      <div className="sp-nb">
        <NewSuperRows draft={draft} set={set} popup={{ portal, phone }} tryIt={false} readerState={readerState} after={curated && record.reach === 'needs_me' ? <SuperLately id={record.id} /> : null} />
        {!curated && (
          <div className="sp-rows sp-rows-recent">
            <SuperRecent id={record.id} />
          </div>
        )}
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
        <button type="button" className="ib-btn ib-pri" disabled={busy || held} onClick={() => void save()} data-super-save="">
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
      <span className="sp-rl" id={`${ids}-e`}>
        {W.recent}
      </span>
      <div className="sp-rv" role="group" aria-labelledby={`${ids}-e`} data-super-recent="">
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

/** Deleted: the dialog closes and the window's toast has Undo, which brings it back as it was. */
function deleted(record: SuperRecord, onToast?: Toast): void {
  closeSuperDialog();
  const undo = () =>
    restoreSuperThread(record.id).catch((cause: unknown) => onToast?.({ icon: 'warn', wrap: true, lead: W.notRestored(record.name, superErrorWords(cause)) }));
  onToast?.({ icon: 'check', lead: W.deleted, phoneLead: W.deletedPhone, detail: record.name, onUndo: () => (onToast(null), void undo()) });
}
