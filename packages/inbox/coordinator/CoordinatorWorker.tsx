import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { latestAgentSeq } from '../seenOnSight';
import { DiagramThreadScope } from '../ask/DiagramThreadScope';
import { ThreadPane } from '../components/Thread';
import { putThread, readThread, useHeldThread } from '../data/queries/thread';
import { threadStepsRead } from '../linkedReads';
import { threadOutbox } from '../machines';
import type { ThreadSlotHost } from '../thread/slotHost';
import { StatusOnTop } from './statusOnTop';
import type { WorkerTarget } from './CoordinatorScreen';
import type { CoordinatorLine } from './useCoordinatorLines';

/** Both views observe the Inbox's copy. Reading history alone never marks a worker seen. */
function useWorker(line: CoordinatorLine, visible: boolean) {
  const client = useQueryClient();
  const id = line.id;
  const held = useHeldThread(id, true);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const retry = () => setAttempt((n) => n + 1);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    setFailed(false);
    readThread(id, 10_000, controller.signal).then((model) => {
      if (!controller.signal.aborted) putThread(client, id, model);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [id, client, visible, attempt, line.row.last_at, line.row.questions?.open, line.place.group]);
  const notice = failed ? (
    <div className="ib-co-retry" role="status">Couldn’t load thread. <button type="button" className="ib-co-link" onClick={retry}>Retry</button></div>
  ) : !held ? <div className="ib-co-retry" role="status">Loading…</div> : null;
  return { client, held, notice, retry };
}

const pending = (q: InboxQuestion) => q.state === 'open' || q.state === 'picked';
function answerOf(q: InboxQuestion) {
  if (q.state === 'closed') return 'Closed';
  if (q.state === 'superseded') return 'Replaced';
  if (q.state === 'answered_in_reply') return q.answered_in_reply?.quote ? `Answered · ${q.answered_in_reply.quote}` : 'Answered in reply';
  const a = q.answer;
  if (q.state === 'open') return 'Needs you';
  const label = q.state === 'picked' ? 'Draft' : 'Answered';
  const text = a?.skipped ? 'Skipped' : [...(a?.selected ?? []), a?.other, a?.text, a?.note].filter(Boolean).join(' · ');
  return text ? `${label} · ${text}` : label;
}

export function WorkerHistory({ line, open, visible }: { line: CoordinatorLine; visible: boolean; open: (target: WorkerTarget) => void }) {
  const { held, notice } = useWorker(line, visible);
  const questions = held?.thread.messages.flatMap((m) => m.questions ?? []).filter((q) => q.kind !== 'action') ?? [];
  questions.sort((a, b) => Number(pending(b)) - Number(pending(a)));
  return (
    <>
      {notice}
      {questions.map((q) => (
        <button type="button" className="ib-co-question" key={q.message_id + ':' + q.key}
          onClick={() => open({ id: line.id, messageId: q.message_id, questionKey: q.key })}>
          <span dir="auto">{q.prompt}</span>
          <span data-pending={pending(q) || undefined} dir="auto">{answerOf(q)}</span>
        </button>
      ))}
    </>
  );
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
}

/** A worker owns its draft, attachments, answers and keys. File and guide routes still belong to the full Inbox. */
export function CoordinatorWorker({ host, line, phone, target, active, visible, onFocus, close }: WorkerProps) {
  const { client, held, retry, notice } = useWorker(line, visible);
  const [landed, setLanded] = useState<WorkerTarget | null>(null);
  const landing = useMemo(() => target?.messageId && target !== landed
    ? { messageId: target.messageId, questionKey: target.questionKey ?? null, terms: [], focus: 'prompt' as const } : null, [target, landed]);
  const id = line.id;
  const scope = useMemo(() => ({ paneId: 'coordinator-' + id, active }), [id, active]);
  // A disclosure is a preview. Only opening a worker tab counts as a look, through the messages actually loaded.
  const [through, setThrough] = useState<number | null>(null);
  const opened = useRef(false);
  const seen = (seq: number, first = false) => {
    setThrough((old) => Math.max(seq, old ?? 0));
    void inboxApi.seen(id, seq, first).then(() => host.refreshList(false)).catch(() => {});
  };
  useEffect(() => {
    if (!visible) opened.current = false;
    if (!visible || !active || opened.current || !held) return;
    opened.current = true;
    const seq = latestAgentSeq(held.thread);
    if (seq !== null) seen(seq, true);
  }, [visible, active, held]);
  if (!held) return notice;
  const thread = held.thread;
  const steps = threadStepsRead(id, host.settings?.steps);
  const route = { page: 'inbox' as const, project: null, thread: id };
  return (
    <StatusOnTop.Provider value={null}>
      <DiagramThreadScope scope={scope} thread={thread} showToast={host.showToast} afterWrite={host.afterWrite}>
        <ThreadPane thread={thread} row={line.row} sent={line.row.sent ?? null} notice={notice}
          phone={phone} covered={!visible} parked={!visible} onPaneFocus={onFocus} backLabel="Threads" onClose={close}
          threadSteps={steps === null ? null : { on: steps, subscribe: host.stepsBus.subscribe }}
          agentContext={host.threadAgentContext} run={held.run} attachCommand={held.attach_command ?? null} onRunChanged={retry}
          onQuestions={host.patchQuestions} onPickSaves={(ids, closed) => host.onPickSaves(ids, closed, id)}
          onChanged={async () => { retry(); await host.afterWrite(); }}
          onSentRead={async (model) => {
            if (model.thread.thread_id !== id) return false;
            putThread(client, id, model);
            void host.refreshList(false);
            return true;
          }}
          seenThrough={through} onSeen={(seq) => { if (visible) seen(seq); }}
          onMarkRead={(read) => void host.markRead(id, read)} onMarkUnread={() => void host.markUnread(id)}
          onAck={(message, on, agent, reaction, was) => void host.acknowledge(id, message, on, agent, reaction, was)}
          onAction={host.markAction} onArchive={(next) => void host.archive(id, thread.messages[0]!.id, next)}
          outbox={threadOutbox(host.outbox, thread)} outboxAll={host.outbox} onDismissOutbox={host.dismissOutbox}
          draftSignal={host.draftSignals.of(id)} filesSignal={host.filesSignals.of(id)}
          landing={landing} onLanded={() => setLanded(target)}
          file={null} onOpenFile={(file) => { if (file) host.go({ ...route, file }); }}
          onOpenNamedFile={(ref) => { if (ref) host.go({ ...route, ref }); }}
          onOpenGuide={(guide, guideAt) => host.go({ ...route, guide, guideAt })}
          remote={host.settings ? host.settings.via === 'tailnet' : null}
          onInboxLink={host.inboxLink} onToast={host.showToast} />
      </DiagramThreadScope>
    </StatusOnTop.Provider>
  );
}
