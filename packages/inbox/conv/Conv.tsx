import '../coordinator/chatBox.css';
import './conv.css';
import type { ReactNode } from 'react';
import { findQuestionBlocks } from '@plannotator/core/question-block';
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { OpenActionItem, OpenQuestion } from '@plannotator/core/inbox-open-questions';
import { reportOutline, waitedWords, withoutBlocks } from './runs';

const Chev = () => (
  <svg className="cv-chev" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 3.5 10.5 8 6 12.5" />
  </svg>
);

function actionBlocks(body: string) {
  const out: { startLine: number; endLine: number }[] = [];
  const lines = body.split('\n');
  let start = -1;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (start < 0 && /^:::action\b/.test(t)) start = i;
    else if (start >= 0 && t === ':::') {
      out.push({ startLine: start + 1, endLine: i + 1 });
      start = -1;
    }
  });
  if (start >= 0) out.push({ startLine: start + 1, endLine: lines.length });
  return out;
}

const moved = new WeakMap<InboxMessageWire, { sign: string; message: InboxMessageWire }>();

/** The message as the stream draws it: what still waits on the person is drawn once, under "Needs you". */
export function inStream(message: InboxMessageWire, openKeys: readonly string[], openActions: boolean): InboxMessageWire {
  if (openKeys.length === 0 && !openActions) return message;
  const sign = `${openKeys.join('\n')}\n${openActions}`;
  const kept = moved.get(message);
  if (kept?.sign === sign) return kept.message;
  const blocks = [
    ...findQuestionBlocks(message.body, { frontmatter: false }).filter((b) => openKeys.includes(b.key)),
    ...(openActions ? actionBlocks(message.body) : []),
  ];
  const next = { ...message, body: withoutBlocks(message.body, blocks) };
  moved.set(message, { sign, message: next });
  return next;
}

const toNeed = (id: string) => {
  const el = document.querySelector<HTMLElement>(`[data-cv-need="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'nearest' });
  el.focus({ preventScroll: true });
};

/** Where a moved question was asked: one quiet line that goes to its card. */
export function AskedLines({ items }: { items: readonly { id: string; prompt: string }[] }) {
  if (items.length === 0) return null;
  return (
    <div className="cv-asked" data-cv-asked="">
      {items.map((item) => (
        <button type="button" key={item.id} className="cv-asked-b" onClick={() => toNeed(item.id)}>
          <span className="cv-asked-p">Asked: {item.prompt}</span>
          <span className="cv-go">Under “Needs you”<Chev /></span>
        </button>
      ))}
    </div>
  );
}

/** A report, closed: its title, its opening words, its sections on one line, and the way in. */
export function ReportBlock({ body, time, fullWhen, isNew, onRead }: { body: string; time: string; fullWhen: string; isNew: boolean; onRead: () => void }) {
  const { title, opening, sections } = reportOutline(body);
  return (
    <button type="button" className="cv-rep" data-cv-report="" aria-expanded={false} aria-label={`${title}, ${fullWhen}${isNew ? ', new' : ''}. Read the report`} onClick={onRead}>
      <span className="cv-rep-t" dir="auto">{title}</span>
      <span className="cv-rep-tm">{time}</span>
      {opening && <span className="cv-rep-o" dir="auto">{opening}</span>}
      <span className="cv-rep-s" dir="auto">{sections.join(' · ')}</span>
      <span className="cv-go">Read the report<Chev /></span>
    </button>
  );
}

export interface NeedsYouProps {
  questions: readonly OpenQuestion[];
  actions: readonly OpenActionItem[];
  messages: readonly InboxMessageWire[];
  /** The messages right above this group: an item asked there needs no line saying where it was asked. */
  near: ReadonlySet<string>;
  now: number;
  name: (message: InboxMessageWire) => string;
  when: (iso: string) => string;
  card: (message: InboxMessageWire, key: string, name: string) => ReactNode;
  checklist: (message: InboxMessageWire, records: InboxQuestion[], name: string) => ReactNode;
  jump: (messageId: string) => void;
}

/** Everything in the thread still required of the person, once, at the end of the stream. */
export function NeedsYou(p: NeedsYouProps) {
  const count = p.questions.length + p.actions.length;
  if (count === 0) return null;
  const byId = new Map(p.messages.map((m) => [m.id, m]));
  const held = [...new Set([...p.questions.map((q) => q.question), ...p.actions.map((a) => a.action)].flatMap((q) => [...(q.holds_up ?? []), ...(typeof q.stopped === 'string' && q.stopped ? [q.stopped] : [])]))];
  const oldest = [...p.questions, ...p.actions].map((i) => i.at).sort()[0]!;
  const side = [held.length === 1 ? `Holds up ${held[0]}` : held.length > 1 ? `Holds up ${held.length} things` : '', p.now - Date.parse(oldest) < 60_000 ? '' : `waiting ${waitedWords(oldest, p.now)}`].filter(Boolean).join(' · ');
  const from = (message: InboxMessageWire) =>
    !p.near.has(message.id) && (
      <button type="button" className="cv-from" onClick={() => p.jump(message.id)}>
        <span>{p.name(message)} asked {p.when(message.created_at)}</span>
        <span className="cv-go">Where it was asked<Chev /></span>
      </button>
    );
  const actionMessages = [...new Set(p.actions.map((a) => a.messageId))];
  return (
    <section className="cv-needs" data-cv-needs="" aria-labelledby="cv-needs-h">
      <div className="cv-needs-head">
        <h3 id="cv-needs-h">Needs you <span className="cv-needs-n">{count}</span></h3>
        <span className="cv-needs-side">{side}</span>
      </div>
      {p.questions.map((q) => {
        const message = byId.get(q.messageId);
        return message && (
          <div className="cv-need" key={q.id} data-cv-need={q.id} data-message-id={q.messageId} tabIndex={-1}>
            {from(message)}
            {p.card(message, q.key, p.name(message))}
          </div>
        );
      })}
      {actionMessages.map((id) => {
        const message = byId.get(id);
        if (!message) return null;
        const records = [...(message.questions ?? []), ...(message.actions ?? [])].filter((a, i, all) => p.actions.some((o) => o.messageId === id && o.key === a.key) && all.findIndex((b) => b.key === a.key) === i);
        return (
          <div className="cv-need" key={id} data-cv-need={`${id}/actions`} data-message-id={id} tabIndex={-1}>
            {from(message)}
            {p.checklist(message, records, p.name(message))}
          </div>
        );
      })}
    </section>
  );
}
