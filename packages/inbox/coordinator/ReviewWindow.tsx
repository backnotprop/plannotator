import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ThreadSlotHost } from '../thread/slotHost';
import { InboxApiError } from '../apiError';
import { inboxApi } from '../api';
import { noteThreadMarks } from '../data/artifactMarks';
import { DecisionMode } from '../decisions/DecisionMode';
import { WhereMenu } from '../decisions/WhereMenu';
import { plainLabel } from '../folding';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { CoordinatorTitle } from './CoordinatorPresence';
import type { WorkerTarget } from './CoordinatorScreen';
import type { Review } from './useReview';
import { ReviewItem } from './ReviewItem';
import { ReviewWall } from './ReviewWall';
import { questionSource, SourceLink } from './QuestionSource';
import { ReviewStrip } from './ReviewStrip';
import { held } from './reviewList';
import { useSitting, type SittingRow } from './reviewSitting';
import { feedbackSender, markAllSeen, markGood, markSeen, present } from './reviewActions';

export function ReviewSwitch({ review }: { review: Review }) {
  const { count, active } = review;
  return <Tip content={active ? 'Back to the chat' : count ? `Review · ${count} waiting` : 'Review'}>
    <button type="button" className="ib-iconbtn ib-artbtn ib-review-icon" aria-pressed={active}
      aria-label={count ? `Review, ${count}` : 'Review'} onClick={() => review.show(!active)}>
      <Icon name="stack" size={17} />{!!count && <span className="ib-artbtn-n" aria-hidden="true">{count}</span>}
    </button>
  </Tip>;
}

const MAX_DOTS = 24;

function Asked({ id, set }: { id: string; set: (id: string) => void }) {
  useEffect(() => set(id), [id, set]);
  return null;
}

export function ReviewWindow({ coordinator, thread, review, host, open }: {
  coordinator: InboxCoordinator; thread: InboxThread; review: Review; host: ThreadSlotHost;
  open: (target: WorkerTarget) => void;
}) {
  const { current, groups, queue, result, draft, show, active } = review;
  const questionPlace = useRef<string | null>(null);
  const wallPlace = useRef({ top: 0, expanded: false });
  const [send] = useState(feedbackSender);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [undo, setUndo] = useState<{ ship: string } | { seen: string[] } | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [jump, setJump] = useState<{ id: string | null; nonce: number }>({ id: null, nonce: 0 });
  const live = useMemo<SittingRow[]>(() => [
    ...(review.cards ?? []).map(d => ({ id: d.id, kind: 'question' as const, done: false, title: plainLabel(d.question.prompt),
      sub: d.thread.id === thread.thread_id ? null : d.thread.thread_name || d.thread.subject, mark: { host: d.session.host, session: d.session.session } })),
    ...review.strip.map(item => ({ id: item.key, kind: 'look' as const, done: !held(item) && item.seen_at != null, title: item.title,
      sub: [item.thread.thread_name, item.thread.subject].find(name => name && name !== item.title) ?? null, mark: { host: item.agent.host, session: item.agent.session } })),
  ], [review.cards, review.strip, thread.thread_id]);
  const rows = useSitting(active, live);
  if (!active && jump.id) setJump(j => ({ id: null, nonce: j.nonce }));
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 9500);
    return () => clearTimeout(timer);
  }, [undo]);
  const files = useQuery({
    queryKey: ['review-files', current?.thread.id, current?.id], enabled: active && !!current,
    queryFn: async () => {
      const model = await inboxApi.attachments(current!.thread.id);
      noteThreadMarks(current!.thread.id, model);
      return [...model.attachments, ...(model.inline_images ?? [])];
    },
  });
  const pull = current?.pulls[0];
  const release = useQuery({
    queryKey: ['review-release', current?.thread.id, pull?.ref], enabled: active && pull?.state === 'merged',
    queryFn: async () => {
      const model = await inboxApi.threadPulls(current!.thread.id, undefined, { releases: true });
      return model.pulls.find(p => p.pull === pull!.ref)?.release ?? null;
    },
  });
  const write = async (action: () => Promise<void>) => {
    if (pending) return;
    setPending(true);
    setError('');
    try { await action(); }
    catch (cause) {
      await result.refetch();
      if (cause instanceof InboxApiError && cause.code === 'look_sent') {
        setUndo(null);
        setError('The agent already received the request to merge.');
      } else if (cause instanceof InboxApiError && cause.code === 'look_replaced') {
        setError('A newer version is ready. Your reply was not sent.');
      } else setError(cause instanceof Error ? cause.message : 'Could not save. Try again.');
    }
    finally { setPending(false); }
  };
  const answer = () => write(async () => {
    if (!current || !files.data) return;
    if (draft.words.trim() || draft.marks.length) {
      const sent = await send(current, draft, files.data);
      if (sent.held) setError('Reply queued until the other computer reconnects.');
    } else if (held(current)) {
      await markGood(current.id, true);
      setUndo({ ship: current.id });
    } else return;
    await result.refetch();
    review.complete(current);
  });
  const wall = !current && !review.deciding;
  const here = review.deciding ? asked : current?.key ?? null;
  const at = here ? rows.findIndex(row => row.id === here) : -1;
  const lastWhere = useRef<string | null>(null);
  const where = wall || rows.length < 2 ? null : at < 0 ? lastWhere.current : `${at + 1} of ${rows.length}`;
  if (at >= 0 && !wall) lastWhere.current = where;
  const done = rows.filter(row => row.done).length;
  const goTo = (id: string) => {
    const look = review.strip.find(item => item.key === id);
    if (look) return review.select(look);
    setJump(j => ({ id, nonce: j.nonce + 1 }));
    show(true, 'queue');
  };
  const hasItems = !!(current || review.count || groups.seen.length || groups.other.length);
  const step = (delta: 1 | -1) => {
    if (!current || pending) return;
    const next = review.strip[review.strip.indexOf(current) + delta];
    if (next) review.select(next);
    else if (delta > 0) show(true, 'wall');
  };
  const full = (target: WorkerTarget) => { show(false); open(target); };
  if (!active) return null;
  return <section className="ib-review-window" aria-label="Review">
    <header>
      <CoordinatorTitle coordinator={coordinator} thread={thread} />
      {where && <WhereMenu align="end" where={where} label={`${where}, ${done} done`} current={here} pick={goTo}
        lead={rows.length <= MAX_DOTS && <span className="ib-dm-dots" aria-hidden="true">
          {rows.map(row => <i key={row.id} data-state={row.id === here ? 'current' : row.done ? 'done' : undefined} />)}
        </span>}
        groups={[['Questions', 'question'], ['Results', 'look']].map(([title, kind]) => ({ title, rows: rows.filter(row => row.kind === kind)
          .map(row => ({ ...row, sub: row.done ? ['Done', row.sub].filter(Boolean).join(' · ') : row.sub,
            gone: row.done && !live.some(l => l.id === row.id) })) }))} />}
      <div className="ib-review-tools">
        {undo && <button type="button" className="ib-co-btn" disabled={pending} onClick={() => void write(async () => {
          if ('ship' in undo) await markGood(undo.ship, false);
          else await Promise.all(undo.seen.map(id => markSeen(id, false)));
          setUndo(null); await result.refetch();
        })}>Undo</button>}
        {hasItems && <>
          <button type="button" className="ib-iconbtn" aria-label="One at a time" aria-pressed={!wall} onClick={() => {
            if (!review.count && groups.seen.length) review.select(groups.seen[0]!);
            else show(true, 'queue');
          }}><svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true"><rect x="2" y="2" width="14" height="14" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg></button>
          <button type="button" className="ib-iconbtn" aria-label="Wall" aria-pressed={wall} onClick={() => show(true, 'wall')}><Icon name="grid" size={18} /></button>
        </>}
        <ReviewSwitch review={review} />
      </div>
    </header>
    {error && <p role="alert" className="ib-look-error">{error}</p>}
    {review.deciding && host.review ? <DecisionMode open start={jump.id ?? questionPlace.current} startNonce={jump.nonce} globalQueue decisions={review.cards}
      embedded={{ chat: thread.thread_id, later: () => review.strip.length ? review.select(review.strip[0]!) : show(true, 'wall'),
        source: (decision, body, flush) => {
          const own = decision.thread.id === thread.thread_id;
          const worker = own && questionSource({ coordinator, rows: host.review!.rows }, decision.question, body);
          const source = worker || { id: decision.thread.id, messageId: decision.message.id, questionKey: decision.question.key,
            name: (own && coordinator.name) || decision.thread.thread_name || decision.thread.subject || 'Original thread' };
          const why = coordinator.managed.find(entry => entry.thread_id === source.id)?.passed_up
            ?.find(item => item.id === decision.id || item.as === decision.id)?.why;
          return <><Asked id={decision.id} set={setAsked} /><SourceLink source={source} open={() => {
            flush();
            questionPlace.current = decision.id;
            full(source);
          }} />
            {why && why !== decision.message.excerpt && why !== decision.question.prompt && <p dir="auto" className="ib-dm-excerpt">{why}</p>}
          </>;
        } }}
      phone={host.phone} {...host.review} outbox={host.outbox} refresh={queue.refresh} readFailed={queue.failed} onReadAgain={queue.refresh}
      onTuck={(id, file, question) => {
        questionPlace.current = question?.key ? question.messageId + '/' + question.key : null;
        const picture = typeof file === 'object' && 'picture' in file ? file : null;
        const ref = typeof file === 'object' && !('picture' in file) ? file : null;
        full({
          id, messageId: question?.messageId ?? ref?.messageId,
          fileName: ref?.path, questionKey: question?.key,
          file: picture ? { id: picture.picture, version: 'current', focus: picture.focus ?? null, view: 'full', set: picture.set } : typeof file === 'string' ? { id: file, version: 'sent', focus: null } : undefined,
        });
      }}
      onClose={() => show(false)} /> : current ? (
        files.data ? <ReviewItem key={current.id} item={present(current, files.data, release.data ?? undefined)} draft={draft}
          step={step} onSeen={current.seen_at === null ? () => {
            void markSeen(current.id).then(() => result.refetch()).catch(() => setError('Could not mark this item as seen.'));
          } : undefined}
          change={patch => review.change(current.id, patch)} pending={pending} send={answer}
          source={{ id: current.thread.id, messageId: current.id, name: current.thread.thread_name || current.thread.subject || current.title }}
          thread={() => full({ id: current.thread.id, messageId: current.id })} />
          : files.isError ? <button className="ib-co-btn" onClick={() => void files.refetch()}>Try loading pictures again</button> : <p role="status">Loading pictures…</p>
      ) : null}
    {current && review.strip.length > 0 && <ReviewStrip review={review} step={step} />}
    {wall && (result.isError ? <button className="ib-co-btn" onClick={() => void result.refetch()}>Try loading Review again</button>
      : !result.data ? <p role="status">Loading…</p>
      : !hasItems && result.data.away.length ? <button className="ib-co-btn" onClick={() => void result.refetch()}>A linked computer is offline. Try again</button>
      : !hasItems ? <p className="ib-review-done" role="status">That’s everything.</p>
      : <ReviewWall {...groups} place={wallPlace.current}
        markAll={pending ? undefined : () => void write(async () => {
          const done = await markAllSeen(groups.fresh);
          if (done.length) setUndo({ seen: done });
          if (done.length < groups.fresh.length) setError('Some items could not be marked as seen. Try again.');
          await result.refetch();
        })}
        questions={review.questions} decide={() => show(true, 'queue')} open={id => review.select(result.data!.items.find(i => i.id === id)!)} />)}
  </section>;
}
