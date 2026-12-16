/**
 * A question that a page in the same message answers (experimental `views`: the agent's pictures, each a button that
 * picks) starts folded to one line, so the choices are not shown twice. The Inbox decides it from the message's own
 * source, never from the page: an ```html block that names `data-pn-answers` and the question (its words, or its key
 * in an attribute). The line is the Inbox's own text: the question's words, the answer once there is one (as the
 * reply's answered line shows it), and the fold's arrow at its right end. A press opens the card for good. It opens by
 * itself when the page did not draw, or when a press in it answered nothing while the question still waits.
 */
import { useCallback, useMemo, useState } from 'react';
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { isHtmlEmbedLanguage } from '@plannotator/ui/components/html-embed/languages';
import type { Block } from '@plannotator/ui/types';
import { normalizeQuestionText, type QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import { pageMissed } from '../../thread/pagePress';
import { pickWords } from '../../components/ReplacedQuestion';
import { Icon } from '../../icons';
import { useViewsOn } from '../../views/viewsOn';
import '../SentFeedback/sentFeedback.css';

const NONE: ReadonlySet<string> = new Set();
const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? _),
  );

/** The keys of `questions` a page in `blocks` answers, read from the message's source. */
export function pageAnsweredKeys(blocks: readonly Block[], questions: readonly InboxQuestion[]): ReadonlySet<string> {
  const pages = blocks.filter((b) => b.type === 'code' && isHtmlEmbedLanguage(b.language) && b.content.includes('data-pn-answers')).map((b) => decode(b.content));
  if (pages.length === 0) return NONE;
  // What the attributes name (a key or words), and the source's words (a page that sets them from script).
  const named = new Set<string>();
  for (const page of pages) {
    for (const m of page.matchAll(/data-pn-answers\s*=\s*(?:'([^']*)'|"([^"]*)")/g)) {
      try {
        const q = (JSON.parse(m[1] ?? m[2] ?? '') as { question?: unknown }).question;
        if (typeof q === 'string') named.add(q.trim()).add(normalizeQuestionText(q));
      } catch {
        // Not JSON: its words are still in the source below.
      }
    }
  }
  const source = pages.map((p) => normalizeQuestionText(p.replace(/\\(.)/g, '$1'))).join('\n');
  const keys = new Set<string>();
  for (const q of questions) {
    if (q.kind === 'action') continue;
    const words = normalizeQuestionText(q.prompt);
    if (named.has(q.key) || (words !== '' && (named.has(words) || source.includes(words)))) keys.add(q.key);
  }
  return keys;
}

/**
 * The fold of one message's page-answered questions: `line` draws a folded one, else undefined (its card). Only an
 * agent's message with `views` on (its page's presses answer), and never in a one-question view (`fold` false).
 */
export function usePageQuestionFold(message: InboxMessageWire, blocks: readonly Block[], fold: boolean, answers: ReadonlyMap<string, QuestionAnswer> | undefined) {
  const on = useViewsOn() && fold && message.author.kind === 'agent';
  const questions = message.questions;
  const keys = useMemo(() => (on ? pageAnsweredKeys(blocks, questions ?? []) : NONE), [on, blocks, questions]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(NONE);
  const [failed, setFailed] = useState(false);
  const onPageFailed = useCallback(() => setFailed(true), []);
  const missed = pageMissed(message);
  const line = useCallback(
    (key: string) => {
      const q = questions?.find((x) => x.key === key);
      if (!q || !keys.has(key) || opened.has(key) || failed) return undefined;
      const waits = q.state === 'open' || q.state === 'picked';
      if (waits && missed && (missed.has('') || missed.has(key) || missed.has(normalizeQuestionText(q.prompt)))) return undefined;
      const answer = answers?.get(key) ?? q.answer;
      const pick = answer ? pickWords(answer) : '';
      const words = answer?.note && !answer.skipped ? (pick ? `${pick} · ${answer.note}` : answer.note) : pick;
      return <PageQuestionLine key={key} question={q} words={words} onOpen={() => setOpened((now) => new Set(now).add(key))} />;
    },
    [questions, keys, opened, failed, missed, answers],
  );
  return { line, onPageFailed, folds: keys.size > 0 };
}

function PageQuestionLine({ question, words, onOpen }: { question: InboxQuestion; words: string; onOpen: () => void }) {
  return (
    <div className="ib-sf ib-pq" data-page-question="">
      {/* The key on the line's button: a jump to the question (its open count, a link) lands here, and Enter opens it. */}
      <button
        type="button"
        className="ib-sf-row"
        data-fold-row=""
        data-question-key={question.key}
        aria-expanded={false}
        onClick={(event) => {
          // The card takes this line's place: the keyboard goes on to it.
          const article = event.currentTarget.closest('[data-message-id]');
          onOpen();
          requestAnimationFrame(() => article?.querySelector<HTMLElement>(`fieldset[data-question-key="${CSS.escape(question.key)}"]`)?.focus({ preventScroll: true }));
        }}
      >
        <span className="ib-sf-ic" aria-hidden="true">
          <Icon name="question" size={13} />
        </span>
        <span className="ib-pq-ask" dir="auto">
          {question.prompt}
        </span>
        {words && (
          <span className="ib-sf-words ib-pq-words" dir="auto">
            {words}
          </span>
        )}
        <FoldChev />
      </button>
    </div>
  );
}
