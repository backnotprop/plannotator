/**
 * PROTOTYPE (design/decide-page, not for merge): the Decide page, built from the owner's Paper comments (2026-12-17). It
 * covers the whole app; one decision in the middle, one dropdown to see and jump between the rest, back and next in the
 * bottom bar. Today's Review card (DecisionMode embedded) over every thread's open questions, then what agents are
 * going ahead with. The thread in place of the card is the Inbox's own thread (App.tsx, `decide=thread`).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { DecideTight } from './FoldedProse';
import { QuestionLooksLead } from '@plannotator/ui/components/blocks/QuestionLooks';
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
import type { FileRef } from '../fileRefs';
import { Tip } from '../components/Tip';
import { DecideSteps as Steps } from './DecideSteps';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { inboxDecidePageShortcuts } from '../shortcuts/decidePage.shortcuts';
import { hasCommandModifier, isComposingKey, isEditableTarget, keyTarget, singleKeysLive } from '../shortcuts/guards';

const noLooks: InboxLookItem[] = [];

/**
 * The card fits the window: no scrolling, like an app. Pictures take the room the words and choices leave; they start
 * at half the card's height and shrink in steps until nothing overflows (the pictures' caps read `--decide-pic`).
 * Long words already fold ("Show all"). Only a card with nothing left to give (tiny window) scrolls.
 */
const READABLE = 150;
function useFit(box: RefObject<HTMLElement | null>, key: string, tight: boolean, setTight: (v: boolean) => void) {
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    let frame = 0;
    const set = (pic: number) => {
      root.style.setProperty('--decide-pic', pic + 'px');
      root.style.setProperty('--decide-lead', Math.round(pic * 0.7) + 'px');
    };
    const fit = () => {
      const main = root.querySelector<HTMLElement>('.ib-dm-main');
      if (!main) return;
      // On a phone the card scrolls, not its main part: whichever of the two overflows.
      const card = main.closest<HTMLElement>('.ib-dm-card');
      const over = () => Math.max(main.scrollHeight - main.clientHeight, card ? card.scrollHeight - card.clientHeight : 0);
      let pic = Math.round(Math.min((card?.clientHeight ?? main.clientHeight) * 0.55, 560));
      set(pic);
      // Pictures shrink to the size they still read at; then the words fold to a few lines; only then pictures go on shrinking.
      const floor = tight ? 48 : READABLE;
      while (over() > 1 && pic > floor) {
        pic = Math.round(pic * 0.88);
        set(pic);
      }
      if (over() > 1 && !tight) setTight(true);
    };
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); };
    fit();
    const size = new ResizeObserver(later);
    size.observe(root);
    const change = new MutationObserver(later);
    change.observe(root, { childList: true, subtree: true });
    root.addEventListener('load', later, true);
    return () => { cancelAnimationFrame(frame); size.disconnect(); change.disconnect(); root.removeEventListener('load', later, true); };
  }, [box, key, tight, setTight]);
}
const threadName = (d: InboxDecision) => d.thread.thread_name || d.thread.subject || 'Thread';
/** A title as plain words: the markup an agent wrote around them does not show in a list row. */
const plain = (s: string) => s.replace(/\*\*|__|`/g, '');
const decidedWords = (d: InboxDecided) => plain(d.text.charAt(0).toUpperCase() + d.text.slice(1));

export function DecidePage({ item: wanted, phone, rows, subscribeQuestions, host, outbox, toThread, openFile, leave }: {
  item?: string | null;
  phone: boolean;
  rows: ReadonlyMap<string, InboxListRow>;
  subscribeQuestions: NonNullable<ThreadSlotHost['review']>['subscribeQuestions'];
  host: { snooze: (threadId: string, until: string) => void };
  outbox: ThreadSlotHost['outbox'];
  /** The card turns into its thread, in place: the Inbox's own thread, alone in the window, with the way back. */
  toThread: (threadId: string, messageId: string | undefined, item: string) => void;
  /** A file under "Based on", in the Inbox's own full screen; closing it comes back to this card. */
  openFile: (threadId: string, file: string | (FileRef & { messageId: string }), item: string) => void;
  leave: () => void;
}) {
  const queue = useDecisionQueue(true, true, rows, () => {});
  const cards = queue.cards;
  const [current, setCurrent] = useState<InboxDecision | null>(null);
  const [start, setStart] = useState<{ id: string | null; nonce: number }>({ id: wanted ?? null, nonce: wanted ? 1 : 0 });
  // Questions wait for the person; what agents are going ahead with comes after them, in the same line.
  const [going, setGoing] = useState(wanted === 'going' || wanted === 'finished');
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
  const ahead: Ahead[] = [
    ...decided.map(d => ({ id: d.id, title: decidedWords(d), thread: d.thread.subject, mark: d.agent })),
    ...work.map(w => ({ id: w.id, title: w.title, thread: w.thread.thread_name || w.thread.subject || w.title, mark: null })),
  ];
  const questions = cards ?? [];
  // Coming back from its thread to a going-ahead card: it is not one of the questions, so open it once the lists are read.
  const [back, setBack] = useState(wanted && wanted !== 'going' && wanted !== 'finished' ? wanted : null);
  useEffect(() => {
    if (!back || !cards || !decidedRead.isFetched || !looks.isFetched) return;
    setBack(null);
    if (!cards.some(d => d.id === back) && ahead.some(a => a.id === back)) { setGoing(true); setPicked(back); }
  }, [back, cards, decidedRead.isFetched, looks.isFetched, ahead]);
  const showWork = going || (!!cards && !cards.length && ahead.length > 0);
  const line = !showWork ? undefined : picked ? decided.find(d => d.id === picked) : decided[0];
  const item = !showWork || line ? undefined : work.find(w => w.id === picked) ?? work[0];
  const shownId = () => (showWork ? line?.id ?? item?.id : current?.id) ?? '';
  const threadId = line?.thread.id ?? item?.thread.id ?? (showWork ? null : current?.thread.id ?? null);
  const drop = (id: string) => { setPicked(null); setGone(g => [...g, id]); };

  // Where the person is, and the one line that back and next walk: the questions, then what goes ahead.
  const order = [...questions.map(d => d.id), ...ahead.map(a => a.id)];
  const at = order.indexOf((showWork ? line?.id ?? item?.id : current?.id) ?? '');
  const jump = (id: string) => {
    if (questions.some(d => d.id === id)) {
      setGoing(false);
      setStart(s => ({ id, nonce: s.nonce + 1 }));
    } else {
      setGoing(true);
      setPicked(id);
    }
  };
  const nav = { back: at > 0 ? () => jump(order[at - 1]!) : undefined, next: at >= 0 && at < order.length - 1 ? () => jump(order[at + 1]!) : undefined };
  // A card just answered leaves the list for a frame before the next one reports itself: the last place stays.
  const lastWhere = useRef<string | null>(null);
  const where = at < 0 ? lastWhere.current : `${at + 1} of ${order.length}`;
  if (at >= 0) lastWhere.current = where;

  const swipe = useRef<HTMLDivElement>(null);
  const [tight, setTight] = useState(false);
  const cardKey = line?.id ?? item?.id ?? current?.id ?? 'card';
  useLayoutEffect(() => setTight(false), [cardKey]);
  useFit(swipe, cardKey, tight, setTight);

  useShortcutScope({
    scope: inboxDecidePageShortcuts,
    handlers: {
      pick: { when: e => singleKeysLive() && !!choices(e)[Number(e.key) - 1], handle: e => choices(e)[Number(e.key) - 1]?.click() },
      accept: { when: e => !!sendPicked(e), handle: e => sendPicked(e)?.click() },
    },
  });

  return <DecideTight.Provider value={tight}><QuestionLooksLead.Provider value><section className="ib-review-window ib-decide" aria-label="Decide">
    <div className="ib-decide-top">
      {where && <Menu.Root onOpenChange={(o) => { if (o) setTimeout(() => document.querySelector('.ib-decide-list [data-here]')?.scrollIntoView({ block: 'center' }), 30); }}>
        <Menu.Trigger className="ib-decide-act ib-decide-where">{where}<Icon name="chevD" size={13} /></Menu.Trigger>
        <Menu.Portal><Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={6}>
          <Menu.Popup className="ib-pm ib-decide-list">
            <Group title="Stopped" list={questions.filter(c => c.question.stopped !== null)} current={order[at]} pick={jump} />
            <Group title="Holding up work" list={questions.filter(c => c.question.stopped === null && c.question.holds_up.length > 0)} current={order[at]} pick={jump} />
            <Group title="Waiting" list={questions.filter(c => c.question.stopped === null && !c.question.holds_up.length)} current={order[at]} pick={jump} />
            {ahead.length > 0 && <Menu.Group>
              <Menu.GroupLabel className="ib-decide-group">Going ahead</Menu.GroupLabel>
              {ahead.map(a => <Menu.Item key={a.id} className="ib-pmi ib-decide-row" aria-current={a.id === order[at] || undefined} data-here={a.id === order[at] || undefined} onClick={() => jump(a.id)}>
                <span>{a.mark && <HostMark host={a.mark.host} agent={a.mark.session} />}</span><b>{plain(a.title)}</b><small>{a.thread}</small>{a.id === order[at] && <Icon name="check" size={17} />}
              </Menu.Item>)}
            </Menu.Group>}
          </Menu.Popup>
        </Menu.Positioner></Menu.Portal>
      </Menu.Root>}
      <div className="ib-review-tools">
        {showWork && gone.length > 0 && <button type="button" className="ib-co-btn" onClick={() => setGone(g => g.slice(0, -1))}>Undo</button>}
        {threadId && <><SnoozeButton pick={until => host.snooze(threadId, until)} />
          <SendToButton rows={rows} from={threadId} /></>}
        <Tip content="Close" side="bottom"><button type="button" className="ib-iconbtn" data-decide-close="" aria-label="Close Decide" onClick={leave}><Icon name="x" size={18} /></button></Tip>
      </div>
    </div>

    <div className="ib-decide-swipe" ref={swipe}>
      {line ? <WentAhead key={line.id} row={line} nav={nav} fine={() => drop(line.id)} openThread={(id, messageId) => toThread(id, messageId, shownId())} />
        : item ? <><Finished key={item.id} item={item} openThread={(id, messageId) => toThread(id, messageId, shownId())} /><div className="ib-look-foot" data-decision-nav=""><Steps {...nav} /></div></>
        : showWork || (cards && !cards.length) ? <p className="ib-review-done" role="status">That’s everything.</p>
        : <DecisionMode open key="decide" globalQueue decisions={cards} rows={rows} outbox={outbox} phone={phone}
          start={start.id} startNonce={start.nonce} refresh={queue.refresh} readFailed={queue.failed} onReadAgain={queue.refresh}
          subscribeQuestions={subscribeQuestions}
          embedded={{ chat: '', later: () => {}, nav, source: (d) => <Source key={d.id} d={d} shown={setCurrent} open={() => toThread(d.thread.id, d.message.id, d.id)} /> }}
          onTuck={(id, opened, q) => {
            if (opened) openFile(id, opened, shownId());
            else toThread(id, q?.messageId, shownId());
          }} onClose={leave} />}
    </div>
  </section></QuestionLooksLead.Provider></DecideTight.Provider>;
}

/** The control a Decide key would act on, when the key is the page's: not typed into a field, held down, or over a menu. */
function decideKeyTarget(event: KeyboardEvent, selector: string): HTMLElement[] {
  const from = keyTarget(event);
  if (event.repeat || isComposingKey(event) || hasCommandModifier(event) || isEditableTarget(from)) return [];
  // Enter on a button or a link is that control's own press.
  if (event.key === 'Enter' && from?.closest('button, a, summary, [role="menuitem"]')) return [];
  // The card is a dialog drawn in the page; any other one, or a menu, keeps its keys.
  if (document.querySelector('dialog[open]:not(.ib-decide dialog), [role="dialog"], [role="menu"]')) return [];
  return [...document.querySelectorAll<HTMLElement>(selector)];
}
const choices = (event: KeyboardEvent) => decideKeyTarget(event, '.ib-decide .ib-dm-card [data-question-control]:not(:disabled)');
/** Send, only once the person has picked: Enter never takes a recommendation nobody chose. */
const sendPicked = (event: KeyboardEvent) => decideKeyTarget(event, '.ib-decide [data-decision-send]:not(:disabled)')
  .find(button => document.querySelector('.ib-decide .ib-dm-card [data-question-control]:checked') && button.textContent !== 'Accept recommended');

type Ahead = { id: string; title: string; thread: string | null; mark: { host: string | null; session: string | null } | null };

function Group({ title, list, current, pick }: { title: string; list: InboxDecision[]; current?: string; pick: (id: string) => void }) {
  if (!list.length) return null;
  return <Menu.Group>
    <Menu.GroupLabel className="ib-decide-group">{title}</Menu.GroupLabel>
    {list.map(d => <Menu.Item key={d.id} className="ib-pmi ib-decide-row" aria-current={d.id === current || undefined} data-here={d.id === current || undefined} onClick={() => pick(d.id)}>
      <span><HostMark host={d.session.host} agent={d.session.session} /></span><b>{plain(d.question.prompt)}</b><small>{threadName(d)}</small>{d.id === current && <Icon name="check" size={17} />}
    </Menu.Item>)}
  </Menu.Group>;
}

/** Who asks, where, when, and the way to the whole story. */
function Source({ d, shown, open }: { d: InboxDecision; shown: (d: InboxDecision) => void; open: () => void }) {
  useEffect(() => shown(d), [d, shown]);
  return <p className="ib-decide-source">
    <HostMark host={d.session.host} agent={d.session.session} />
    <b>{agentLabel(d)}</b>
    <span>{d.thread.project.name}</span>
    <span>{relativeTime(d.message.created_at, Date.now())}</span>
    <button type="button" className="ib-decide-thread" onClick={open}><span dir="auto">{threadName(d)}</span><Icon name="chevR" size={13} /></button>
  </p>;
}

function SnoozeButton({ pick }: { pick: (until: string) => void }) {
  const [view, setView] = useState<SnoozeView>('times');
  const [open, setOpen] = useState(false);
  return <Menu.Root open={open} onOpenChange={(o) => { setOpen(o); setView('times'); }}>
    <Tip content="Snooze" side="bottom"><Menu.Trigger className="ib-decide-act ib-decide-word" data-decide-snooze="" aria-label="Snooze this thread">
      <Icon name="clock" size={16} /><span className="ib-decide-wordtext">Snooze</span>
    </Menu.Trigger></Tip>
    <Menu.Portal><Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={6}>
      <Menu.Popup className="ib-pm">
        <SnoozeTimes view={view} onView={setView} onPick={pick} onClose={() => setOpen(false)} />
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}

function SendToButton({ rows, from }: { rows: ReadonlyMap<string, InboxListRow>; from: string }) {
  const seen = new Set<string>();
  const others = [...rows.values()].filter(r => r.thread_id !== from).flatMap(r => {
    const name = r.thread_name || r.subject;
    if (!name || seen.has(name)) return [];
    seen.add(name);
    return [{ id: r.thread_id, name }];
  }).slice(0, 5);
  return <Menu.Root>
    <Tip content="Send to an agent" side="bottom"><Menu.Trigger className="ib-decide-act ib-decide-word" data-decide-sendto="" aria-label="Send to another agent">
      <Icon name="send" size={16} /><span className="ib-decide-wordtext">Send to an agent</span>
    </Menu.Trigger></Tip>
    <Menu.Portal><Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={6}>
      <Menu.Popup className="ib-pm">
        {others.map(o => <Menu.Item key={o.id} className="ib-pmi">{o.name}</Menu.Item>)}
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}

/** Something an agent decided without asking: keep going, or say what to change. Nothing waits on it. */
function WentAhead({ row, nav, fine, openThread }: { row: InboxDecided; nav: { back?: () => void; next?: () => void }; fine: () => void; openThread: (threadId: string, messageId?: string) => void }) {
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
        <button type="button" className="ib-decide-thread" onClick={() => openThread(row.thread.id, row.message_id)}><span dir="auto">{name}</span><Icon name="chevR" size={13} /></button>
      </p>
      {around && <ContextMarkdown className="ib-body ib-decide-around" markdown={around} />}
      <small>Going ahead unless you change it</small>
      <h2 dir="auto">{(row.text.charAt(0).toUpperCase() + row.text.slice(1)).replaceAll('`', '')}</h2>
    </article>
    <div className="ib-look-foot" data-decision-nav="">
      <Steps {...nav} />
      <div className="ib-look-field"><textarea rows={1} dir="auto" aria-label="What to change" placeholder="Change it…" value={words} onChange={e => setWords(e.target.value)} /></div>
      <button type="button" className="ib-look-go" data-decision-send="" onClick={fine}>{words.trim() ? 'Send change' : 'Mark as seen'}</button>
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
