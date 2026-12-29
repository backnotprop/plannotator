import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { inboxPermissionCommandLine, isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { inboxQuestionWaitsOnPerson } from '@plannotator/core/inbox-questions';
import type { InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { CircleCheck16, Pierre } from '@plannotator/ui/components/space/pierre';
import { createLookPoster } from '../data/actions/seen';
import { SEEN_RETRIES, SEEN_RETRY_MS } from '../app/constants';
import { inboxApi } from '../api';
import { latestAgentSeq } from '../seenOnSight';
import { DiagramThreadScope } from '../ask/DiagramThreadScope';
import { ThreadPane } from '../components/Thread';
import { rowInDone } from '../doneMenu';
import { inboxKeys } from '../data/keys';
import { currentThread, putSentAnswer, putThread, readThread, threadReadsOut, useCurrentThread } from '../data/queries/thread';
import { onThreadStale, readWithRetries } from '../decisions/readRetry';
import { threadStepsRead } from '../linkedReads';
import { threadOutbox } from '../machines';
import { withReviewTies } from '../thread/reviewTies';
import { useReposPending } from '../thread/useReposPending';
import type { ThreadSlotHost } from '../thread/slotHost';
import { OpenThread } from './CoordinatorPeek';
import { reasonOf } from './rowReason';
import { StatusOnTop } from './statusOnTop';
import { runLineRead } from '../openThreadReads';
import { because, noteDeliveriesReads } from '../readCauses';
import type { WorkerTarget } from './CoordinatorScreen';
import type { CoordinatorLine } from './useCoordinatorLines';
import { fileNameIn, type CoordinatorFile } from './coordinatorFiles';
import type { OpenFileRef } from '../components/ReferencedFilePane';

/**
 * Both views observe the Inbox's copy. Reading history alone never marks a worker seen. `old`: a tab kept while hidden
 * is back with a copy that may have missed something, not to be drawn until its read lands.
 */
function useWorker(line: CoordinatorLine, visible: boolean, run = false) {
  const client = useQueryClient();
  const id = line.id;
  const held = useCurrentThread(id, run);
  const [shown, setShown] = useState({ visible, old: false });
  let { old } = shown;
  if (shown.visible !== visible) {
    old = visible && !!held && !currentThread(client, id);
    setShown({ visible, old });
  }
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    if (!visible) return;
    return onThreadStale(client, id, retry);
  }, [client, id, visible, retry]);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setFailed(false);
    const from = Date.now();
    const landed = () => {
      setFailed(false);
      setShown((was) => (was.old ? { ...was, old: false } : was));
    };
    const again = () => {
      // Another view's read brought it meanwhile.
      if ((client.getQueryState(inboxKeys.thread(id))?.dataUpdatedAt ?? 0) > from && currentThread(client, id)) return landed(), 'stop';
      return threadReadsOut(id) ? 'wait' : 'read';
    };
    const stop = readWithRetries(() => readThread(id, 10_000, controller.signal), { onRead: (model) => (putThread(client, id, model), landed()), onFailed: () => setFailed(true) }, { tries: 1, waitMs: 0, again });
    return () => {
      stop();
      controller.abort();
    };
  }, [id, client, visible, attempt, line.row.last_at, line.row.questions?.open, line.row.questions?.picked, line.place.group]);
  const notice = failed ? (
    <div className="ib-co-retry" role="status">Couldn’t load thread. <button type="button" className="ib-co-link" onClick={retry}>Retry</button></div>
  ) : !held || old ? <div className="ib-co-retry" role="status">Loading…</div> : null;
  return { client, held, old, notice, retry };
}

const pending = inboxQuestionWaitsOnPerson;
/** An open question's line under its prompt: a saved pick not sent yet reads Draft. */
function answerOf(q: InboxQuestion) {
  if (q.state !== 'picked') return 'Needs you';
  const a = q.answer;
  const text = a?.skipped ? 'Skipped' : [...(a?.selected ?? []), a?.other, a?.text, a?.note].filter(Boolean).join(' · ');
  return text ? `Draft · ${text}` : 'Draft';
}

export function WorkerHistory({ line, open, visible, decide }: { line: CoordinatorLine; visible: boolean; open: (target: WorkerTarget) => void; decide?: ThreadSlotHost['decideQuestion'] }) {
  const { held: copy, old, notice } = useWorker(line, visible);
  const held = old ? null : copy;
  const watch = visible && line.place.group === 'needs_you' ? decide?.watch : undefined;
  useEffect(() => watch?.(line.id), [watch, line.id]);
  // Only what still waits on the person (the person's pick, 2026-12-14): no answered, replaced or closed questions.
  const cards = held?.thread.messages.flatMap((m) => (m.questions ?? []).filter((q) => q.kind !== 'action' && pending(q)).map((q) => {
    const id = q.message_id + '/' + q.key;
    const canDecide = watch && decide?.available(line.id, id) && decide.open;
    const command = m.author.kind === 'agent' && isInboxPermissionSession(m.author.session) ? inboxPermissionCommandLine(m.body, q.prompt) : null;
    return { id, q, canDecide, command };
  })) ?? [];
  // The words over the row's details, when they are a waiting action item's: pressed, they open Decide on that one.
  const reason = reasonOf(line);
  const action = reason && watch && decide
    ? held?.thread.messages.flatMap((m) => m.actions ?? []).find((q) => q.prompt === reason && pending(q) && decide.available(line.id, q.message_id + '/' + q.key))
    : undefined;
  const first = cards.find((card) => card.canDecide) ?? cards[0];
  const thread = <OpenThread key="open" line={line} onOpen={() => open({ id: line.id })} />;
  // The two reads land separately. Keep each prompt and the one thread action keyed across both.
  const history: ReactNode[] = [];
  if (!first) history.push(<div key="thread" className="ib-co-actions">{thread}</div>);
  for (const card of cards) {
    const { id, q, canDecide, command } = card;
    const paired = card === first;
    const showAction = canDecide || (paired && watch);
    history.push(
      <button key={id} type="button" className="ib-co-question" data-repeats-reason={(command ?? q.prompt) === line.place.why || undefined}
        aria-haspopup={canDecide ? 'dialog' : undefined}
        onClick={(event) => canDecide ? canDecide(line.id, id, event.currentTarget) : open({ id: line.id, messageId: q.message_id, questionKey: q.key })}>
        <span dir="auto">{command ? <code className="ib-mono">{command}</code> : q.prompt}</span>
        {(!showAction || q.state === 'picked') && <span data-pending="" dir="auto">{answerOf(q)}</span>}
      </button>
    );
    if (!paired && !canDecide) continue;
    history.push(
      <div key={paired ? 'thread' : 'actions-' + id} className="ib-co-actions">
        {showAction && (
          <button key={id} type="button" className="ib-co-decide" disabled={!canDecide} data-co-decide={canDecide ? id : undefined}
            onClick={(event) => canDecide && canDecide(line.id, id, event.currentTarget)}>
            <Pierre icon={CircleCheck16} />Open Decision mode
          </button>
        )}
        {paired && thread}
      </div>
    );
  }
  return (
    <>
      {action && decide && (
        <button type="button" className="ib-co-reason" dir="auto" aria-haspopup="dialog" data-co-decide-action={action.message_id + '/' + action.key}
          onClick={(event) => decide.open(line.id, action.message_id + '/' + action.key, event.currentTarget)}>{reason}</button>
      )}
      {notice}
      {history}
    </>
  );
}

/** Opening a worker reads through the loaded messages. Later arrivals are marked on sight by ThreadPane. */
export function useWorkerLook(host: Pick<ThreadSlotHost, 'trackLook' | 'refreshList'>, id: string,
  thread: InboxThread | undefined, selected: boolean, active: boolean) {
  const [through, setThrough] = useState<number | null>(null);
  const opened = useRef(false);
  const openingSeq = useRef<number | null>(null);
  const poster = useMemo(() => createLookPoster({
    retries: SEEN_RETRIES,
    retryMs: SEEN_RETRY_MS,
    track: host.trackLook,
    send: (key, seq) => inboxApi.seen(key, seq, openingSeq.current === seq),
    landed: (_, seq) => {
      setThrough((old) => Math.max(seq, old ?? 0));
      because('look');
      return host.refreshList(false);
    },
  }), [host.trackLook, host.refreshList]);
  useEffect(() => () => poster.stop(), [poster]);
  useEffect(() => {
    // A dialog or another split pane can cover a selected tab. Returning is not a new opening look.
    if (!selected) opened.current = false;
    if (!selected || !active || opened.current || !thread) return;
    opened.current = true;
    if (thread.messages.every((m) => typeof m.seq === 'number')) setThrough((old) => old ?? 0);
    const seq = latestAgentSeq(thread);
    openingSeq.current = seq;
    if (seq !== null) poster.post(id, seq);
  }, [selected, active, thread, poster, id]);
  return { through, poster };
}

interface WorkerProps {
  host: ThreadSlotHost;
  line: CoordinatorLine;
  phone: boolean;
  target: WorkerTarget | null;
  active: boolean;
  visible: boolean;
  onFocus: () => void;
  close: () => void;
  file: CoordinatorFile | null;
  namedFile: OpenFileRef | null;
  openFile: (file: CoordinatorFile | null, name?: string) => void;
  openNamedFile: (ref: OpenFileRef | null, name?: string) => void;
}

/** A worker owns its draft, attachments, answers and keys. Guides open in the full Inbox. */
export function CoordinatorWorker({ host, line, phone, target, active, visible, onFocus, close, file, namedFile, openFile, openNamedFile }: WorkerProps) {
  const { client, held, old, retry, notice } = useWorker(line, visible, true);
  useReposPending(visible ? line.id : null, held?.thread.repos_pending === true, retry);
  const [landed, setLanded] = useState<WorkerTarget | null>(null);
  const landing = useMemo(() => target?.messageId && target !== landed
    ? { messageId: target.messageId, questionKey: target.questionKey ?? null, terms: [], focus: 'prompt' as const } : null, [target, landed]);
  // The worker's Artifacts (or Links) view lives in its tab: the address stays the coordinator's.
  const [view, setView] = useState<'artifacts' | 'links' | null>(null);
  const [seenTarget, setSeenTarget] = useState(target);
  if (target !== seenTarget) {
    setSeenTarget(target);
    if (target?.messageId) setView(null); // A press that lands on a message shows the messages.
  }
  const id = line.id;
  const scope = useMemo(() => ({ paneId: 'coordinator-' + id, active }), [id, active]);
  const { through, poster } = useWorkerLook(host, id, old ? undefined : held?.thread, !!target, active);
  const loaded = !!held;
  const live = !!(held?.thread.swarm || held?.run?.own);
  const launched = !!(held?.run || held?.thread.swarm || held?.thread.messages.some((m) => m.launch));
  useEffect(() => {
    if (!visible) return;
    return host.stepsBus.subscribe((change) => {
      const moved = (typeof change === 'object' || change === 'presence') && runLineRead(typeof change === 'object' ? change.runs : undefined, id, loaded ? { launched, live } : null);
      if (moved) noteDeliveriesReads('launched');
      if (change === '*' || moved) retry();
    });
  }, [visible, loaded, launched, live, id, host.stepsBus, retry]);
  if (!held) return notice;
  const thread = held.thread;
  const steps = threadStepsRead(id, host.settings?.steps);
  const route = { page: 'inbox' as const, project: null, thread: id };
  return (
    <StatusOnTop.Provider value={null}>
      {old && <div data-co-old="">{notice}</div>}
      <DiagramThreadScope scope={scope} thread={thread} showToast={host.showToast} afterWrite={host.afterWrite}>
        <ThreadPane coordinatorWorker thread={withReviewTies(thread, host.settings?.code_review?.on)} row={line.row} sent={line.row.sent ?? null} notice={old ? null : notice}
          phone={phone} covered={!visible || old} parked={!visible || old} onPaneFocus={onFocus} backLabel="Threads" onClose={close}
          threadSteps={steps === null ? null : { on: steps, subscribe: host.stepsBus.subscribe }}
          agentContext={host.threadAgentContext} run={held.run} attachCommand={held.attach_command ?? null} onRunChanged={retry}
          onQuestions={host.patchQuestions} onPickSaves={(ids, closed) => host.onPickSaves(ids, closed, id)}
          onChanged={async () => { retry(); await host.afterWrite(); }}
          onSentRead={async (model) => {
            if (model.thread.thread_id !== id) return false;
            putSentAnswer(client, id, model);
            void host.listOfSend(id, model.cursor);
            return true;
          }}
          seenThrough={through} onSeen={(seq) => { if (visible && seq > (through ?? 0)) poster.post(id, seq); }}
          onMarkRead={(read) => void host.markRead(id, read)} onMarkUnread={() => void host.markUnread(id)}
          onAck={(message, on, agent, reaction, was) => void host.acknowledge(id, message, on, agent, reaction, was)}
          onAction={host.markAction} inDone={rowInDone(line.row)} onDone={(next) => void host.moveDone(id, next)} onArchive={(next) => void host.archive(id, thread.messages[0]!.id, next)}
          outbox={threadOutbox(host.outbox, thread)} outboxAll={host.outbox} onDismissOutbox={host.dismissOutbox}
          draftSignal={host.draftSignals.of(id)} filesSignal={host.filesSignals.of(id)}
          landing={landing} onLanded={() => setLanded(target)}
          file={file} onOpenFile={(next) => openFile(next, next ? fileNameIn(thread, next.id) : undefined)}
          artifacts={view !== null} onArtifacts={(open) => setView(open ? 'artifacts' : null)}
          links={view === 'links'} onLinks={(on) => setView(on ? 'links' : 'artifacts')}
          namedFile={namedFile} onOpenNamedFile={(ref) => openNamedFile(ref, ref ? ref.path.split(/[\\/]/).pop() || ref.path : undefined)}
          onOpenGuide={(guide, guideAt) => host.go({ ...route, guide, guideAt })}
          remote={host.settings ? host.settings.via === 'tailnet' : null}
          onInboxLink={host.inboxLink} onToast={host.showToast} />
      </DiagramThreadScope>
    </StatusOnTop.Provider>
  );
}
