import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { InboxQuestion } from '@plannotator/core/inbox-types';
import { readInboxQuestionKind } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { FieldVoice } from '../components/FieldVoice';
import { Icon } from '../icons';

/** The footer edits the same answer the choice card saves. Words alone answer the question.
 * With a choice they are its note. A recommendation stays unpicked until the person accepts it. */
export function ReviewQuestionFoot({ question, permission, disabled, staged, change, send, later, changed, nav }: {
  question: InboxQuestion;
  /** Its card has its own answer buttons, which send at once: no words or Send here. */
  permission: boolean;
  disabled: boolean;
  staged: boolean;
  change: (answer: QuestionAnswer | null) => void;
  send: () => void;
  later: () => void;
  changed: boolean;
  /** PROTOTYPE, the Decide page: back and next stand where Later is. */
  nav?: { back?: () => void; next?: () => void };
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [recording, setRecording] = useState(false);
  const kind = readInboxQuestionKind(question.kind);
  const answer = question.answer;
  const choice = kind === 'single' || kind === 'multi';
  const base: QuestionAnswer | null = kind === 'unknown' || kind === 'action' ? null
    : { v: 1, key: question.key, kind, prompt: question.prompt, selected: [] };
  const selected = question.choices.filter(c => c.recommended).map(c => c.label);
  const suggested = question.suggested_text;
  const recommendation = !answer && base && (selected.length || suggested)
    ? { ...base, selected, ...(!selected.length && suggested ? (choice ? { other: suggested } : { text: suggested }) : {}) }
    : undefined;
  const hasChoice = !!answer?.selected.length;
  const words = (kind === 'text' ? answer?.text : hasChoice ? answer?.note : answer?.other) ?? '';
  return <div className="ib-look-foot" data-decision-nav="">
    {nav ? <>
      <button type="button" className="ib-co-btn ib-decide-step" aria-label="Back" disabled={!nav.back || recording} onClick={nav.back}><Icon name="back" size={17} /></button>
      <button type="button" className="ib-co-btn ib-decide-step" aria-label="Next" disabled={!nav.next || recording} onClick={nav.next}><Icon name="chevR" size={17} /></button>
    </> : <button type="button" className="ib-co-btn" data-decision-later="" onClick={later} disabled={disabled || recording}>Later</button>}
    {!permission && <>{base ? <div className="ib-look-field">
      <textarea ref={field} rows={1} dir="auto" data-field-voice-room="" aria-label="Feedback" placeholder={kind === 'text' ? 'Your answer…' : hasChoice ? 'Add a note…' : 'Something else…'}
        value={words} readOnly={disabled} onChange={event => {
          const text = event.target.value;
          if (kind === 'text') change(text || answer?.images?.length || answer?.note ? { ...base, note: answer?.note, images: answer?.images, text } : null);
          else if (answer && hasChoice) change({ ...answer, note: text || undefined });
          else change(text || answer?.images?.length ? { ...base, images: answer?.images, other: text } : null);
        }} />
      <FieldVoice textareaRef={field} onBusyChange={setRecording} />
    </div> : <span className="ib-dm-navsp" />}
    <button type="button" className="ib-look-go" data-decision-send="" disabled={disabled || recording || (!changed && !recommendation && !staged && !answer)}
      onClick={() => {
        // Decide reads the current card synchronously when Send starts.
        if (!changed && recommendation) flushSync(() => change(recommendation));
        send();
      }}>{changed ? 'Review changes' : recommendation ? 'Accept recommended' : 'Send'}</button></>}
  </div>;
}
