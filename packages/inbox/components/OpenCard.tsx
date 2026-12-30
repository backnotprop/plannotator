/**
 * The hover card of a row with something open: its questions, its action items, and what each one stops or holds up.
 * It takes its size from the row's counts and `waits`, so the words the read brings (openItems.ts) fill lines that are
 * already there. `only`: one kind's card, on that kind's own mark.
 */
import type { ReactNode } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { plainAsk, useOpenItems, type OpenItem, type OpenItems } from './openItems';
import { STEP_RANK, STOPPED_FALLBACK, actionCountWords, badgeWords, questionMarkWords, rowMarks, tidyWaitText, type WaitStep } from './RowBadge';

export const OPEN_CARD_LINES = 5;

export type OpenKind = 'question' | 'action';

export interface OpenLine {
  id: string;
  /** Null: its words are on their way. */
  text: string | null;
  stopped: string | null;
  holds: string | null;
}

export interface OpenGroup {
  kind: OpenKind;
  lines: OpenLine[];
  more: number;
}

export interface OpenCardModel {
  step: WaitStep;
  title: string | null;
  groups: OpenGroup[];
  /** What stops or is held up, when no line says it (an older Inbox names no question for it). */
  rest: string | null;
}

const stepOf = (item: Pick<OpenItem, 'stopped' | 'holds_up'>): WaitStep => (item.stopped !== null ? 'stop' : item.holds_up.length > 0 ? 'hold' : 'open');
const names = (all: readonly string[]) => [...new Set(all)].map((name) => tidyWaitText(name)).join(', ');
const lineOf = (item: OpenItem): OpenLine => ({
  id: item.id,
  text: item.text,
  stopped: item.stopped === null ? null : tidyWaitText(item.stopped),
  holds: item.holds_up.length > 0 ? names(item.holds_up) : null,
});

export function openCardModel(row: InboxListRow, read: OpenItems, only?: OpenKind): OpenCardModel | null {
  const marks = rowMarks(row);
  const waits: OpenItem[] = (row.waits ?? []).map((w) => ({ id: `${w.message_id}/${w.key}`, action: w.key.startsWith('a-'), text: plainAsk(w.prompt), stopped: w.stopped, holds_up: w.holds_up }));
  const items = Array.isArray(read) ? (read as readonly OpenItem[]) : null;
  const group = (kind: OpenKind): OpenGroup | null => {
    const mine = (all: readonly OpenItem[]) => all.filter((item) => item.action === (kind === 'action'));
    const total = Math.max(kind === 'action' ? marks.actions : marks.questions, items ? mine(items).length : 0);
    if (total < 1 || (only && only !== kind)) return null;
    // Those that stop or hold up work first, as the row's `waits` have them, so none moves when the rest come.
    const known = mine(items ?? waits).sort((a, b) => STEP_RANK[stepOf(b)] - STEP_RANK[stepOf(a)]);
    const lines = known.map(lineOf);
    const first = row.questions.prompt ? plainAsk(row.questions.prompt) : '';
    const alone = kind === 'action' ? marks.questions < 1 : marks.actions < 1;
    if (!items && first && alone && !known.some((item) => item.text === first)) lines.push({ id: 'first', text: first, stopped: null, holds: null });
    const files = kind === 'question' ? Math.min(row.questions.approvals ?? 0, total - lines.length) : 0;
    const waiting = read === null ? total - lines.length - files : 0;
    for (let i = 0; i < waiting; i++) lines.push({ id: `wait${i}`, text: null, stopped: null, holds: null });
    if (files > 0) lines.push({ id: 'files', text: `${files} ${files === 1 ? 'file' : 'files'} to approve`, stopped: null, holds: null });
    // Nothing named it (the read failed, or it waits in the reply draft): the row's own words.
    if (lines.length === 0) return { kind, lines: [{ id: 'count', text: kind === 'action' ? actionCountWords(total) : questionMarkWords(total, 'open'), stopped: null, holds: null }], more: 0 };
    const shown = lines.slice(0, OPEN_CARD_LINES);
    return { kind, lines: shown, more: Math.max(0, total - shown.length - (shown.at(-1)?.id === 'files' ? files - 1 : 0)) };
  };
  const groups = [group('question'), group('action')].filter((g) => g !== null);
  if (groups.length === 0) return null;
  const step = only === 'question' ? marks.question : only === 'action' ? marks.action : STEP_RANK[marks.action] > STEP_RANK[marks.question] ? marks.action : marks.question;
  if (step === 'open') return { step, title: null, groups, rest: null };
  const own = only ? new Set(waits.filter((w) => w.action === (only === 'action')).flatMap((w) => w.holds_up)) : null;
  const title = step === 'stop' ? 'Stopped' : own && own.size > 0 ? `Holds up ${own.size}` : badgeWords(row)!;
  const said = groups.some((g) => g.lines.some((line) => line.stopped !== null || line.holds !== null));
  return { step, title, groups, rest: said ? null : row.questions.holds_up.length > 0 ? `Holds up: ${names(row.questions.holds_up)}` : step === 'stop' ? STOPPED_FALLBACK : null };
}

const HEADS: Record<OpenKind, string> = { question: 'Questions', action: 'Action items' };
const under = (line: OpenLine) => [line.stopped !== null && `Stopped: ${line.stopped}`, line.holds !== null && `Holds up: ${line.holds}`].filter(Boolean).join(' · ');

const ended = (text: string) => (/[.?!…؟。？！]$/.test(text) ? text : `${text}.`);

/** The card in sentences, for the row's description. */
export function openCardWords(model: OpenCardModel): string {
  const groups = model.groups.map((g) => {
    const lines = g.lines.filter((line) => line.text !== null).map((line) => [line.text!, under(line)].filter(Boolean).map(ended).join(' '));
    return lines.length > 0 ? `${HEADS[g.kind]}: ${lines.join(' ')}${g.more > 0 ? ` And ${g.more} more.` : ''}` : '';
  });
  return [model.title && `${model.title}.`, ...groups, model.rest && ended(model.rest)].filter(Boolean).join(' ');
}

export function OpenCardWords({ row }: { row: InboxListRow }) {
  const model = openCardModel(row, useOpenItems(row));
  return <>{model ? openCardWords(model) : ''}</>;
}

export function OpenCard({ row, only, glyph, agent, mark, time }: { row: InboxListRow; only?: OpenKind; glyph: OpenKind; agent: string; mark: ReactNode; time: string }) {
  const read = useOpenItems(row);
  const model = openCardModel(row, read, only);
  if (!model) return null;
  return (
    <div className={`ib-wcard ib-wc-${model.step}`} data-wait-card={model.step} aria-busy={read === null || undefined}>
      {model.title && (
        <div className="ib-wc-head">
          <span className="ib-wc-tri" data-wait-card-glyph={glyph}>
            {glyph === 'action' ? <Icon name="todoOpen" size={14} /> : <Icon name="questionBubble" size={14} className="ib-qbub" />}
          </span>
          <span className="ib-wc-h">{model.title}</span>
          {row.thread_name && (
            <span className="ib-wc-chip" dir="auto">
              {row.thread_name}
            </span>
          )}
        </div>
      )}
      {model.groups.map((group) => (
        <div key={group.kind} className="ib-oc-group" data-open-group={group.kind}>
          <div className="ib-wc-sub">{HEADS[group.kind]}</div>
          {group.lines.map((line) => (
            <div key={line.id} className="ib-oc-line" data-open-line="">
              {line.text === null ? <span className="ib-oc-wait" /> : <span dir="auto">{line.text}</span>}
              {(line.stopped !== null || line.holds !== null) && (
                <span className="ib-oc-why" dir="auto" data-tone={line.stopped !== null ? 'stop' : 'hold'}>
                  {under(line)}
                </span>
              )}
            </div>
          ))}
          {group.more > 0 && <div className="ib-oc-line ib-wc-more">+{group.more} more</div>}
        </div>
      ))}
      {model.rest && <div className="ib-wc-row">{model.rest}</div>}
      <div className="ib-wc-foot">
        {mark}
        <span className="ib-wc-agent">{agent}</span>
        <span aria-hidden="true">·</span>
        <span>{time}</span>
      </div>
    </div>
  );
}
