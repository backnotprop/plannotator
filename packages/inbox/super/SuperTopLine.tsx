/**
 * A super thread's first line in its open thread (the owner's pick: "the thread's top line is the way into settings"):
 * "<mark> harbor PRs · every event, no AI · 3 today", one button that opens its settings; hovering it shows Settings.
 * It sits where a swarm thread's summary row sits (the thread's meta line), so Thread.tsx gives it no lines of its own.
 *
 * "today": the super thread's events today, from the server's counts (`counts.today`, kept current by `super-counts`);
 * before they are read, this thread's own events since midnight (its `super_event` messages, a collapsed one by its count). Off
 * (the switch), or a thread with no super thread's events: nothing.
 */
import { useId, useMemo, useState, type ReactNode } from 'react';
import { inboxHostName, type InboxSuperEventMeta } from '@plannotator/core/inbox-types';
import { formatCount } from '@plannotator/core/inbox-format';
import { Icon } from '../icons';
import { recordApp, superSourceName, todayStart } from './rowLook';
import { AppStack, stackMarks } from './AppStack';
import { useSuperOn } from './superOn';
import { openSuperDialog } from './dialogState';
import { pollSuperThread, useSuperCounts, useSuperRecord, useSuperSources } from './superStore';
import { superComputerName } from './superWhere';
import { clockTime, lastCheckSays } from './githubWords';
import { useReaderName } from './readerName';
import { SUPER_WORDS as W } from './words';

type Messages = readonly { created_at: string; super_event?: InboxSuperEventMeta }[];

/** The super thread a thread's events name (its newest), and its events today. */
export function superOfThread(messages: Messages, dayStart: number): { meta: InboxSuperEventMeta; today: number } | null {
  let meta: InboxSuperEventMeta | null = null;
  let today = 0;
  for (const message of messages) {
    if (!message.super_event) continue;
    meta = message.super_event;
    if (Date.parse(message.created_at) >= dayStart) today += Math.max(1, message.super_event.count ?? 1);
  }
  return meta ? { meta, today } : null;
}

export function SuperTopLine({ meta, today: own }: { meta: InboxSuperEventMeta; today: number }) {
  // The record's name and icon when the window has read it (a rename since these events), else the events' own. An
  // open super thread asks for the read: its counts say the super thread's events today across all its threads.
  const record = useSuperRecord(meta.super_id, true);
  const stackId = useId();
  const counts = useSuperCounts(meta.super_id);
  // A linked computer's super thread: that computer's GitHub connection, and its name where the words say where.
  const machine = record?.machine ?? null;
  const { github } = useSuperSources(machine);
  // Until the counts are read, this thread's own events today (the server's `today` is the local day, as here).
  const today = counts?.today ?? own;
  const name = record?.name ?? meta.name ?? W.loading;
  const icon = record ? record.icon : meta.icon;
  const app = meta.toolkit ? { toolkit: meta.toolkit, name: meta.toolkit_name ?? meta.toolkit } : recordApp(record);
  const failed = lastCheckSays(counts?.last_error_code, github, app.toolkit ? (app.name ?? app.toolkit) : null, machine ? superComputerName(machine) : null);
  // An agent-curated one says who reads (readerName.ts: the name the brought line uses too); one whose reader the
  // window cannot read says nothing there.
  const readerSaid = useReaderName(record);
  const reader = record?.reach === 'needs_me' ? readerSaid : null;
  // A watch has no events to read: its agent checks on a schedule.
  const watch = record?.triggers?.find((t) => t.kind === 'watch');
  const how = record?.enabled === false ? W.paused : watch ?W.checksEvery(inboxHostName(record?.agent || 'claude-code'), watch.every_minutes) : reader === null ? W.everyEvent : reader ? W.readsEach(reader) : null;
  // The apps it is focused on beside its source: one stack, named to a screen reader as the button's description.
  const marks = stackMarks({ key: 'source', source: meta.source, icon, ...app, name: app.name ?? superSourceName(meta.source) ?? name }, record?.apps ?? []);
  if (failed) return <SuperCheckLine id={meta.super_id} name={name} mark={<AppStack marks={marks} kind="line" />} failed={failed} code={counts?.last_error_code ?? ''} />;
  return (
    <button type="button" className="sp-top" onClick={() => openSuperDialog({ kind: 'edit', id: meta.super_id, name })} aria-label={W.settingsOf(name)} aria-describedby={marks.length > 1 ? stackId : undefined} data-super-top={meta.super_id}>
      <AppStack marks={marks} kind="line" id={stackId} />
      <b dir="auto">{name}</b>
      <span className="sp-top-d">
        · {how && `${how} · `}
        {W.today(formatCount(today))}
      </span>
      <span className="sp-top-set" aria-hidden="true">
        <Icon name="settings" size={14} />
        {W.settings}
      </span>
    </button>
  );
}

/**
 * The top line while the super thread's last check of GitHub failed (`counts.last_error_code`): its mark and name, what
 * went wrong in place of its usual facts, and one action: Settings (where the fix is said), Try again (ask GitHub
 * again), or none while GitHub asked to wait. A Try again asked too soon says when the next check is.
 */
function SuperCheckLine({ id, name, mark, failed, code }: { id: string; name: string; mark: ReactNode; failed: NonNullable<ReturnType<typeof lastCheckSays>>; code: string }) {
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const retry = async () => {
    setBusy(true);
    setNext(null);
    try {
      const polled = await pollSuperThread(id);
      if (!polled.polled && polled.retry_at) setNext(clockTime(polled.retry_at));
    } catch {
      // The counts say how it went; the line stays as it was.
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sp-top sp-top-fail" data-super-top={id} data-super-failed={code}>
      <span className="sp-top-mk" aria-hidden="true">
        {mark}
      </span>
      <b dir="auto">{name}</b>
      <span className="sp-top-d" data-super-top-says="">
        · {next ? W.nextCheck(next) : failed.words}
      </span>
      {failed.action === 'settings' && (
        <button type="button" className="ib-btn ib-ghost sp-act" onClick={() => openSuperDialog({ kind: 'edit', id, name })} aria-label={W.settingsOf(name)} data-super-top-act="settings">
          {W.settings}
        </button>
      )}
      {failed.action === 'retry' && !next && (
        <button type="button" className="ib-btn ib-ghost sp-act" disabled={busy} onClick={() => void retry()} data-super-top-act="retry">
          {W.tryAgain}
        </button>
      )}
    </div>
  );
}

/**
 * Thread.tsx: the swarm summary row's slot, given the super thread's top line when the thread has none (one call
 * around `useThreadSwarm`). Every render reads the thread's messages once; nothing is subscribed but the switch.
 */
export function useSuperLine<T extends { row: ReactNode }>(swarmUi: T, thread: { thread_id: string; messages: Messages }): T {
  const on = useSuperOn();
  const found = useMemo(() => (on ? superOfThread(thread.messages, todayStart()) : null), [on, thread.messages]);
  if (!found || swarmUi.row) return swarmUi;
  return { ...swarmUi, row: <SuperTopLine meta={found.meta} today={found.today} /> };
}
