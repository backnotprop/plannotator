/**
 * The thread pane's three tabs' contents (docs/agent-guides/inbox-window.md, "The thread pane"): each a timeline down a
 * thin rail, built from the model alone (`@plannotator/shared/inbox/thread-pane`). An item of Waiting on you or Decided
 * is a button that takes the person to its card in the thread (the thread's own `jumpTo`).
 */
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { useState } from 'react';
import type { ThreadPaneAgent, ThreadPaneAnswer, ThreadPaneCardTarget, ThreadPaneChecklist, ThreadPaneDecision, ThreadPaneWaitingItem } from '@plannotator/shared/inbox/thread-pane';
import { agentName, clockTime, dayWords, fullTime, plural, shortTime, whenTime } from '../format';
import { plainLabel } from '../folding';
import { AuthorMark, Icon } from '../icons';
import { Tip } from '../components/Tip';
import { shownCount } from '../components/RowBadge';
import { presenceClass, stepsListLabels } from '../steps/model';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';

type Jump = (target: ThreadPaneCardTarget) => void;

function Who({ agent }: { agent: ThreadPaneAgent | null }) {
  if (!agent) return null;
  return (
    <span className="ib-tp-who">
      <AuthorMark author={agent} />
      <span className="ib-tp-whoname">{agentName(agent)}</span>
    </span>
  );
}

function When({ at, words = whenTime(at) }: { at: string; words?: string }) {
  return words ? (
    <Tip content={fullTime(at)}>
      <time className="ib-tp-when" dateTime={at}>
        {words}
      </time>
    </Tip>
  ) : null;
}

// ── Working on ──

export function WorkingTab({ lists }: { lists: readonly ThreadPaneChecklist[] }) {
  if (lists.length === 0) return <p className="ib-tp-empty" data-thread-pane-empty="working">No checklist in this thread yet.</p>;
  const labels = stepsListLabels(lists);
  return (
    <div className="ib-tp-rail" data-thread-pane-list="working">
      {lists.map((list, index) => (
        <WorkingList key={list.id} list={list} label={labels[index]!} />
      ))}
    </div>
  );
}

/** One session's list. Its presence class (as on the thread's checklist) is what turns the spinner of its step in progress. */
function WorkingList({ list, label }: { list: ThreadPaneChecklist; label: string }) {
  const [doneOpen, setDoneOpen] = useState(false);
  const open = list.steps.filter((s) => s.status === 'doing' || s.status === 'waiting' || s.status === 'todo');
  const closed = list.steps.filter((s) => s.status === 'done' || s.status === 'dropped');
  const dropped = closed.filter((s) => s.status === 'dropped').length;
  const doneWords = [list.done > 0 || dropped === 0 ? `${list.done} done` : null, dropped > 0 ? `${dropped} dropped` : null].filter(Boolean).join(', ');
  const last = list.lastDoneAt ? shortTime(list.lastDoneAt) : '';
  return (
    <section className={`ib-tp-group ${presenceClass(list.presence)}`} aria-label={`${label}'s checklist`} data-thread-pane-checklist={list.id}>
      <div className="ib-tp-item ib-tp-agent">
        <span className="ib-tp-mark ib-tp-agentmark">
          <AuthorMark author={list.agent} />
        </span>
        <h3 className="ib-tp-agentname">{label}</h3>
      </div>
      <ul className="ib-tp-steps">
        {open.map((step, i) => (
          <li key={`${i}:${step.step}`} className="ib-tp-item ib-tp-step" data-step-status={step.status}>
            <span className="ib-tp-mark">
              <StepGlyph status={step.status} size={12} />
            </span>
            <span className="ib-tp-main">
              <span className="ib-tp-line">
                <span className="ib-tp-steptext" dir="auto">
                  {step.step}
                </span>
                {step.status !== 'todo' && <When at={step.since} words={whenTime(step.since) ? `since ${whenTime(step.since)}` : ''} />}
              </span>
              {step.status === 'waiting' && <span className="ib-tp-wait">Waiting on you</span>}
              {step.status !== 'waiting' && step.note && (
                <span className="ib-tp-note" dir="auto">
                  {step.note}
                </span>
              )}
            </span>
          </li>
        ))}
        {closed.length > 0 && (
          <li className="ib-tp-item ib-tp-step ib-tp-doneline">
            <span className="ib-tp-mark">
              <StepGlyph status="done" size={12} />
            </span>
            <span className="ib-tp-main">
              <span className="ib-tp-line">
                <button type="button" className="ib-tp-donebtn" data-fold-row="" aria-expanded={doneOpen} onClick={() => setDoneOpen((was) => !was)} data-thread-pane-done="">
                  {doneWords}
                  <FoldChev open={doneOpen} />
                </button>
                {last && <When at={list.lastDoneAt!} words={`last ${last}`} />}
              </span>
              {doneOpen && (
                <ul className="ib-tp-donelist">
                  {closed.map((step, i) => (
                    <li key={`${i}:${step.step}`} className="ib-tp-doneitem" data-step-status={step.status}>
                      <StepGlyph status={step.status} size={11} />
                      <span dir="auto">{step.step}</span>
                      {step.status === 'done' && <When at={step.since} words={shortTime(step.since)} />}
                    </li>
                  ))}
                </ul>
              )}
            </span>
          </li>
        )}
      </ul>
    </section>
  );
}

// ── Waiting on you ──

export function WaitingTab({ items, onJump }: { items: readonly ThreadPaneWaitingItem[]; onJump: Jump }) {
  if (items.length === 0) return <p className="ib-tp-empty" data-thread-pane-empty="waiting">Nothing is waiting on you here.</p>;
  return (
    <ul className="ib-tp-rail" data-thread-pane-list="waiting">
      {items.map((item) => (
        <li key={item.id}>
          <button type="button" className="ib-tp-item ib-tp-go" onClick={() => onJump(item.target)} data-thread-pane-item={item.id} data-kind={item.kind}>
            <span className="ib-tp-mark ib-tp-disc">
              <Icon name={item.kind === 'action' ? 'todoOpen' : 'questionBubble'} size={14} />
            </span>
            <span className="ib-tp-main">
              <span className="ib-tp-prompt" dir="auto">
                {plainLabel(item.prompt)}
              </span>
              <span className="ib-tp-meta">
                {item.stopped !== null && (
                  <Tip content={item.stopped} when={() => !!item.stopped}>
                    <span className="ib-tp-stop">
                      <Icon name="stop" size={11} />
                      Stopped
                    </span>
                  </Tip>
                )}
                {item.stopped === null && item.holdsUp.length > 0 && (
                  <Tip content={item.holdsUp.join(', ')}>
                    <span className="ib-tp-hold">
                      <Icon name="pause" size={11} />
                      Holds up
                    </span>
                  </Tip>
                )}
                {item.draft && <span className="ib-tp-draft">Draft</span>}
                <Who agent={item.askedBy} />
                <When at={item.askedAt} />
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ── Decided ──

/**
 * The answer's words: the main line, a second quiet line (a note beside choices, or Skip's), and whether it came from a
 * reply. A picked label reads as its plain words (`plainLabel`), as the prompts here do.
 */
export function answerWords(answer: ThreadPaneAnswer): { main: string; aside: string | null; fromReply: boolean } {
  if (answer.kind === 'in_reply') return { main: answer.quote, aside: null, fromReply: true };
  if (answer.kind === 'skipped') return { main: 'Skipped', aside: answer.note, fromReply: false };
  const picked = [...answer.selected.map(plainLabel), ...(answer.other ? [answer.other] : [])].join(', ');
  const main = answer.text || picked;
  return main ? { main, aside: answer.note, fromReply: false } : { main: answer.note ?? '', aside: null, fromReply: false };
}

export function DecidedTab({ items, onJump }: { items: readonly ThreadPaneDecision[]; onJump: Jump }) {
  if (items.length === 0) return <p className="ib-tp-empty" data-thread-pane-empty="decided">No answers in this thread yet.</p>;
  // Grouped by the day the answer was sent ("today", "yesterday", "Nov 25"), newest first as the model has them.
  const groups: { day: string; items: ThreadPaneDecision[] }[] = [];
  for (const item of items) {
    const day = item.answeredAt ? dayWords(item.answeredAt) : '';
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return (
    <div className="ib-tp-rail" data-thread-pane-list="decided">
      {groups.map((group, g) => (
        <section key={`${g}:${group.day}`} className="ib-tp-group" aria-label={group.day || undefined}>
          {group.day && <h3 className="ib-tp-day">{group.day}</h3>}
          <ul>
            {group.items.map((item) => {
              const words = answerWords(item.answer);
              return (
                <li key={item.id}>
                  <button type="button" className="ib-tp-item ib-tp-go" onClick={() => onJump(item.target)} data-thread-pane-item={item.id} data-answer={item.answer.kind}>
                    <span className="ib-tp-mark ib-tp-me" aria-hidden="true">
                      Me
                    </span>
                    <span className="ib-tp-main">
                      <span className="ib-tp-q" dir="auto">
                        {plainLabel(item.prompt)}
                      </span>
                      <span className={`ib-tp-a${item.answer.kind === 'skipped' ? ' ib-tp-askip' : ''}`} dir="auto">
                        {words.fromReply ? `“${words.main}”` : words.main}
                      </span>
                      {words.aside && (
                        <span className="ib-tp-note" dir="auto">
                          {words.aside}
                        </span>
                      )}
                      <span className="ib-tp-meta">
                        <span>You</span>
                        {item.answeredAt && <When at={item.answeredAt} words={clockTime(item.answeredAt)} />}
                        {words.fromReply && <span className="ib-tp-fromreply">· from your reply</span>}
                        {item.askedBy && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>asked by</span>
                            <Who agent={item.askedBy} />
                          </>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** A tab's count as the tab shows it: none for zero, "99+" past 99 (a row's count's rule); its name keeps the exact count. */
export function tabCount(n: number): string {
  return n > 0 ? shownCount(n) : '';
}

export const TAB_LABEL = { working: 'Working on', waiting: 'Waiting on you', decided: 'Decided' } as const;

/** What a screen reader hears for a tab: "Waiting on you, 3 items". */
export function tabName(tab: keyof typeof TAB_LABEL, count: number): string {
  if (tab === 'working' || count === 0) return TAB_LABEL[tab];
  return `${TAB_LABEL[tab]}, ${plural(count, tab === 'waiting' ? 'item' : 'answer')}`;
}
