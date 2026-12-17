/**
 * PROTOTYPE (design/decide-page, not for merge): the Decide page. Today's Review card (DecisionMode embedded) over every
 * thread's open questions, then the finished work nobody has seen. `look`: a, one card; b, the card beside its thread;
 * c, the queue down the side.
 */
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Menu } from '@base-ui/react/menu';
import type { InboxDecision, InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxLookItem, InboxLooksWire } from '@plannotator/core/inbox-looks';
import { SnoozeTimes, type SnoozeView } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import type { ThreadSlotHost } from '../thread/slotHost';
import { inboxApi, get } from '../api';
import { inboxUrl, rememberMachine } from '../inboxUrl';
import { HostMark, Icon } from '../icons';
import { relativeTime } from '../relativeTime';
import { agentLabel } from './EndScreen';
import { DecisionMode } from './DecisionMode';
import { useDecisionQueue } from './useDecisionQueue';
import { decisionName, readAgentDecisions } from '../agentDecisions';
import { agentNamesNow } from '../agents/agentNames';
import type { InboxDecided } from '../../shared/inbox/decided';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { ReviewItem, type ReviewDraft } from '../coordinator/ReviewItem';
import { present, feedbackSender } from '../coordinator/reviewActions';
import '../coordinator/reviewWindow.css';
import '../coordinator/reviewItem.css';
import './decidePage.css';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { inboxDecidePageShortcuts } from '../shortcuts/decidePage.shortcuts';
import { hasCommandModifier, isComposingKey, isEditableTarget, keyTarget, singleKeysLive } from '../shortcuts/guards';

const noLooks: InboxLookItem[] = [];
/** Look b draws this page in two places of the window; the pile stays as it was. */
let keptPile: 'waits' | 'going' = 'waits';
const projectName = (d: InboxDecision) => d.thread.project.name;
const threadName = (d: InboxDecision) => d.thread.thread_name || d.thread.subject || 'Thread';

export function DecidePage({ look, item: wanted, phone, rows, subscribeQuestions, host, outbox, openThread }: {
  look: 'a' | 'b' | 'c';
  item?: string | null;
  phone: boolean;
  rows: ReadonlyMap<string, InboxListRow>;
  subscribeQuestions: NonNullable<ThreadSlotHost['review']>['subscribeQuestions'];
  host: { snooze: (threadId: string, until: string) => void };
  outbox: ThreadSlotHost['outbox'];
  openThread: (threadId: string, messageId?: string, replace?: boolean) => void;
}) {
  const queue = useDecisionQueue(true, true, rows, () => {});
  const cards = queue.cards;
  const [current, setCurrent] = useState<InboxDecision | null>(null);
  const [start, setStart] = useState<{ id: string | null; nonce: number }>({ id: null, nonce: 0 });
  // Two piles: what waits for the person, and what agents are already going ahead with.
  const [pile, setPile] = useState<'waits' | 'going'>(wanted === 'going' || wanted === 'finished' ? 'going' : keptPile);
  keptPile = pile;
  const [gone, setGone] = useState<string[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const decidedRead = useQuery({ queryKey: ['decide-decided'], queryFn: ({ signal }) => readAgentDecisions(signal) });
  const looks = useQuery({
    queryKey: ['decide-looks'],
    queryFn: async ({ signal }) => {
      const wire = await get<InboxLooksWire>(inboxUrl('/looks', 'machines=1'), signal);
      for (const i of wire.items) rememberMachine([i.id, i.thread.id, ...i.views.map(v => v.attachment_id)], i.machine);
      return wire;
    },
  });
  const work = (looks.data?.items ?? noLooks).filter(i => i.state === 'finished' && !i.list?.holds && i.seen_at == null && !gone.includes(i.id));
  const decided = (decidedRead.data?.decided ?? []).filter(d => !d.rule && !gone.includes(d.id));
  const questions = cards?.length ?? 0;
  const ahead = decided.length + work.length;
  const showWork = pile === 'going';
  const line = !showWork ? undefined : picked ? decided.find(d => d.id === picked) : wanted === 'finished' ? undefined : decided[0];
  const item = !showWork || line ? undefined : work.find(w => w.id === picked) ?? work[0];
  const threadId = line?.thread.id ?? item?.thread.id ?? (showWork ? null : current?.thread.id ?? null);
  const messageId = line?.message_id ?? item?.id ?? current?.message.id;
  const drop = (id: string) => { setPicked(null); setGone(g => [...g, id]); };
  useEffect(() => {
    if (look === 'b' && threadId) openThread(threadId, messageId, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, threadId, messageId]);

  const head = <header>
    <h1 className="ib-decide-title">Decide</h1>
    <div className="ib-flip" role="group" aria-label="Which pile">
      <button type="button" aria-pressed={!showWork} onClick={() => setPile('waits')}>{phone ? 'Waits' : 'Waits for you'} {questions > 0 && <span>{questions}</span>}</button>
      <button type="button" aria-pressed={showWork} onClick={() => { setPile('going'); setPicked(null); }}>Going ahead {ahead > 0 && <span data-quiet="">{ahead}</span>}</button>
    </div>
    {threadId && <div className="ib-review-tools">
      {showWork && gone.length > 0 && <button type="button" className="ib-co-btn" onClick={() => setGone(g => g.slice(0, -1))}>Undo</button>}
      <SnoozeButton phone={phone} pick={until => host.snooze(threadId, until)} />
      <SendToButton phone={phone} rows={rows} from={threadId} />
    </div>}
  </header>;

  useShortcutScope({
    scope: inboxDecidePageShortcuts,
    handlers: {
      pick: { when: e => singleKeysLive() && !!choices(e)[Number(e.key) - 1], handle: e => choices(e)[Number(e.key) - 1]?.click() },
      accept: { when: e => !!sendPicked(e), handle: e => sendPicked(e)?.click() },
    },
  });

  const card = <div className="ib-decide-swipe">
    {line ? <WentAhead key={line.id} row={line} fine={() => drop(line.id)} openThread={openThread} />
      : item ? <Finished key={item.id} item={item} openThread={openThread} /> : showWork || (cards && !cards.length)
      ? <p className="ib-review-done" role="status">That’s everything.</p>
      : <DecisionMode open key="decide" globalQueue decisions={cards} rows={rows} outbox={outbox} phone={phone}
        start={start.id} startNonce={start.nonce} refresh={queue.refresh} readFailed={queue.failed} onReadAgain={queue.refresh}
        subscribeQuestions={subscribeQuestions}
        embedded={{ chat: '', later: () => {}, source: (d) => <Source key={d.id} d={d} shown={setCurrent} open={() => openThread(d.thread.id, d.message.id)} /> }}
        onTuck={(id, _file, q) => openThread(id, q?.messageId)} onClose={() => {}} />}
  </div>;

  return <section className="ib-review-window ib-decide" data-look={look} aria-label="Decide">
    {head}
    {look === 'c' ? <div className="ib-decide-split">
      <nav className="ib-decide-queue" aria-label="Both piles">
        <QueueGroup title="Stopped" list={(cards ?? []).filter(c => c.question.stopped !== null)} current={showWork ? null : current?.id} pick={pickCard} />
        <QueueGroup title="Holding up work" list={(cards ?? []).filter(c => c.question.stopped === null && c.question.holds_up.length > 0)} current={showWork ? null : current?.id} pick={pickCard} />
        <QueueGroup title="Waiting" list={(cards ?? []).filter(c => c.question.stopped === null && !c.question.holds_up.length)} current={showWork ? null : current?.id} pick={pickCard} />
        {ahead > 0 && <><h2>Going ahead</h2>
          {decided.map(d => <button type="button" key={d.id} aria-current={d.id === line?.id} onClick={() => { setPile('going'); setPicked(d.id); }}>
            <HostMark host={d.agent.host} agent={d.agent.session} /><b>{(d.text.charAt(0).toUpperCase() + d.text.slice(1)).replaceAll('`', '')}</b><small>{d.thread.subject}</small></button>)}
          {work.map(w => <button type="button" key={w.key} aria-current={w.id === item?.id} onClick={() => { setPile('going'); setPicked(w.id); }}>
            <b>{w.title}</b><small>{w.thread.thread_name || w.thread.subject}</small></button>)}
        </>}
      </nav>
      <div className="ib-decide-card">{card}</div>
    </div> : card}
  </section>;

  function pickCard(id: string) {
    setPile('waits');
    setStart(s => ({ id, nonce: s.nonce + 1 }));
  }
}

/** The control a Decide key would act on, when the key is the page's: not typed into a field, held down, or over a menu. */
function decideKeyTarget(event: KeyboardEvent, selector: string): HTMLElement[] {
  const from = keyTarget(event);
  if (event.repeat || isComposingKey(event) || hasCommandModifier(event) || isEditableTarget(from)) return [];
  // Enter on a button or a link is that control's own press.
  if (event.key === 'Enter' && from?.closest('button, a, summary, [role="menuitem"]')) return [];
  // The card is a dialog drawn in the page; any other one, or a menu, keeps its keys.
  if (document.querySelector('dialog[open]:not(.ib-decide dialog), [role="menu"]')) return [];
  return [...document.querySelectorAll<HTMLElement>(selector)];
}
const choices = (event: KeyboardEvent) => decideKeyTarget(event, '.ib-decide .ib-dm-card [data-question-control]:not(:disabled)');
/** Send, only once the person has picked: Enter never takes a recommendation nobody chose. */
const sendPicked = (event: KeyboardEvent) => decideKeyTarget(event, '.ib-decide [data-decision-send]:not(:disabled)')
  .find(button => document.querySelector('.ib-decide .ib-dm-card [data-question-control]:checked') && button.textContent !== 'Accept recommended');

function QueueGroup({ title, list, current, pick }: { title: string; list: InboxDecision[]; current?: string | null; pick: (id: string) => void }) {
  if (!list.length) return null;
  return <><h2>{title}</h2>{list.map(d => <button type="button" key={d.id} aria-current={d.id === current} onClick={() => pick(d.id)}>
    <HostMark host={d.session.host} agent={d.session.session} />
    <b>{d.question.prompt}</b><small>{threadName(d)}</small>
  </button>)}</>;
}

/** Who asks, where, when, and the way to the whole story. */
function Source({ d, shown, open }: { d: InboxDecision; shown: (d: InboxDecision) => void; open: () => void }) {
  useEffect(() => shown(d), [d, shown]);
  return <p className="ib-decide-source">
    <HostMark host={d.session.host} agent={d.session.session} />
    <b>{agentLabel(d)}</b>
    <span>{projectName(d)}</span>
    <span>{relativeTime(d.message.created_at, Date.now())}</span>
    <button type="button" className="ib-decide-thread" onClick={open}><span dir="auto">{threadName(d)}</span><Icon name="external" size={13} /></button>
  </p>;
}

function SnoozeButton({ phone, pick }: { phone: boolean; pick: (until: string) => void }) {
  const [view, setView] = useState<SnoozeView>('times');
  const [open, setOpen] = useState(false);
  return <Menu.Root open={open} onOpenChange={(o) => { setOpen(o); setView('times'); }}>
    <Menu.Trigger className="ib-decide-act" data-decide-snooze="" aria-label="Snooze this thread">
      <Icon name="clock" size={15} />{!phone && <><span>Snooze</span><Icon name="chevD" size={13} /></>}
    </Menu.Trigger>
    <Menu.Portal><Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={6}>
      <Menu.Popup className="ib-pm">
        <SnoozeTimes view={view} onView={setView} onPick={pick} onClose={() => setOpen(false)} />
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}

function SendToButton({ phone, rows, from }: { phone: boolean; rows: ReadonlyMap<string, InboxListRow>; from: string }) {
  const seen = new Set<string>();
  const others = [...rows.values()].filter(r => r.thread_id !== from).flatMap(r => {
    const name = r.thread_name || r.subject;
    if (!name || seen.has(name)) return [];
    seen.add(name);
    return [{ id: r.thread_id, name }];
  }).slice(0, 5);
  return <Menu.Root>
    <Menu.Trigger className="ib-decide-act" data-decide-sendto="" aria-label="Send to another agent">
      <Icon name="send" size={15} />{!phone && <><span>Send to an agent</span><Icon name="chevD" size={13} /></>}
    </Menu.Trigger>
    <Menu.Portal><Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={6}>
      <Menu.Popup className="ib-pm">
        {others.map(o => <Menu.Item key={o.id} className="ib-pmi">{o.name}</Menu.Item>)}
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}

/** Something an agent decided without asking: keep going, or say what to change. Nothing waits on it. */
function WentAhead({ row, fine, openThread }: { row: InboxDecided; fine: () => void; openThread: (threadId: string, messageId?: string) => void }) {
  const [words, setWords] = useState('');
  // What the agent said around its decision, so the card stands alone.
  const thread = useQuery({ queryKey: ['decide-went', row.thread.id], queryFn: async () => (await inboxApi.thread(row.thread.id)).thread });
  const around = thread.data?.messages.find(m => m.id === row.message_id)?.body.split('\n').filter(l => !l.startsWith('Decided:')).join('\n').trim();
  const name = thread.data?.thread_name || row.thread.subject || 'Thread';
  return <div className="ib-decide-went">
    <article>
      <p className="ib-decide-source">
        <HostMark host={row.agent.host} agent={row.agent.session} />
        <b>{decisionName(row, agentNamesNow())}</b>
        <span>{row.project.name}</span>
        <span>{relativeTime(row.at, Date.now())}</span>
        <button type="button" className="ib-decide-thread" onClick={() => openThread(row.thread.id, row.message_id)}><span dir="auto">{name}</span><Icon name="external" size={13} /></button>
      </p>
      {around && <ContextMarkdown className="ib-body ib-decide-around" markdown={around} />}
      <small>Going ahead unless you change it</small>
      <h2 dir="auto">{(row.text.charAt(0).toUpperCase() + row.text.slice(1)).replaceAll('`', '')}</h2>
    </article>
    <div className="ib-look-foot" data-decision-nav="">
      <div className="ib-look-field"><textarea rows={1} dir="auto" aria-label="What to change" placeholder="Change it…" value={words} onChange={e => setWords(e.target.value)} /></div>
      <button type="button" className="ib-look-go" data-decision-send="" onClick={fine}>{words.trim() ? 'Send change' : 'Keep going'}</button>
    </div>
  </div>;
}

function Finished({ item, openThread }: { item: InboxLookItem; openThread: (threadId: string, messageId?: string) => void }) {
  const [draft, setDraft] = useState<ReviewDraft>({ words: '', marks: [] });
  const [send] = useState(feedbackSender);
  const files = useQuery({
    queryKey: ['decide-files', item.thread.id, item.id],
    queryFn: async () => {
      const model = await inboxApi.attachments(item.thread.id);
      return [...model.attachments, ...(model.inline_images ?? [])];
    },
  });
  if (!files.data) return <p role="status">Loading pictures…</p>;
  return <ReviewItem key={item.id} item={present(item, files.data, undefined)} draft={draft} step={() => {}}
    change={patch => setDraft(d => ({ ...d, ...patch }))} pending={false}
    send={() => send(item, draft, files.data!)}
    source={{ id: item.thread.id, messageId: item.id, name: item.thread.thread_name || item.thread.subject || item.title }}
    thread={() => openThread(item.thread.id, item.id)} />;
}
