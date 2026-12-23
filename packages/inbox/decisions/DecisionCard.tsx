/**
 * One card of decision mode (approval "inbox-decision-mode"; the owner, 2026-11-24: "ensure the decision mode
 * supported the new various Question card fields/capabilities ... without losing the focus mode emphasis").
 *
 * A question is drawn by the thread's own card: the message's body through `MessageBody` (ui `Viewer` and
 * `QuestionBlock`), only this question's card (`onlyQuestion`). So everything the thread's card shows shows here:
 * Before/After with the change marked, Where, Shows, Stakes, Why, Holds up, Stopped, Pros/Cons, picture choices,
 * "Try prototype", Other, a note and Skip, a pick-any and a text question. Its answers are the thread's drafts: the
 * same records, saved through the same picks route, tagged "Draft" on the card in both places.
 *
 * An action item keeps decision mode's own card (Open, Copy, Done and Can't do it), as before.
 */
import type { PrototypeQuestion } from '../prototypes';
import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { QuestionOtherToolsContext } from '@plannotator/ui/components/QuestionOtherTools';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import { InlineMarkdown, RefUserLinksContext } from '@plannotator/ui/components/InlineMarkdown';
import type { InboxAttachment, InboxDecision, InboxMessageWire, InboxProjectRepo, InboxQuestion, InboxThread } from '@plannotator/core/inbox-types';
import { readInboxQuestionKind } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import { agentName } from '../format';
import { Icon } from '../icons';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { DrawBox, FoldedProse } from './FoldedProse';
import { useRefRepo } from '../links';
import { useMentionLink } from '../mentionLinks';
import { MessageBody } from '../parts/MessageBody/MessageBody';
import type { MessageBodyProps } from '../parts/MessageBody/types';
import { QuestionEnlarge } from '../parts/QuestionEnlarge/QuestionEnlarge';
import { usePassedUpComments } from '../coordinator/usePassedUpComments';
import { AnnotationsList } from '../components/AnnotationsChip';
import type { FileRef } from '../fileRefs';
import { answerWords, isPermissionDecision } from './model';
import { cardFilesLine, decisionCardFiles } from './cardFiles';
import { proseParts, questionProse, questionAround } from '@plannotator/core/inbox-question-alone';
import { DontAskCards } from '../components/DontAsk';
import { CommentPictures, QuestionPictures } from '../commentPictures';
import type { LightboxPicture } from '../choicePictures';
import { DecisionLookPane, useDecisionLook, useLookStacked } from './DecisionLook';

/**
 * A line the card draws as a sentence: its first letter capitalised, but only when its first word is plain lower-case
 * letters (a-z, then a space, or a punctuation mark and a space), so a URL, a path, `code` or a name such as iOS stays
 * as written.
 */
export function sentence(text: string | null | undefined): string | null {
  const trimmed = text?.trim();
  if (!trimmed) return null;
  return /^[a-z]+[,;:.!?]?(?:\s|$)/.test(trimmed) ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : trimmed;
}

/** The context without the `Stopped:` and `Holds up:` lines (drawn as their own lines under the prompt). */
function contextWithout(context: string): string {
  return context
    .split('\n')
    .filter((line) => !/^\s*(?:stopped|holds up)\s*:/i.test(line))
    .join('\n')
    .trim();
}

/** What the card hands the thread's card: the message's body, its folder and repo, and the thread's answers. */
export interface CardBody {
  message: InboxMessageWire;
  projectRoot: string;
  repo: InboxProjectRepo | null;
  answers: ReadonlyMap<string, QuestionAnswer>;
  footerFor: (key: string) => string | null;
  /** The thread's messages: a thing to look at that an earlier message sent opens in the viewer (DecisionLook.tsx). */
  threadMessages?: readonly InboxMessageWire[];
  /** The thread itself: its comments are the card's (passedUpComments.ts), drawn on its words and sent with it. */
  thread?: InboxThread;
}

/**
 * The thread's question part, with the thread's own comments on its words (usePassedUpComments.ts, as a passed-up card
 * and the thread itself have them): selected words open the selection bar, and a comment goes with this Send.
 */
function CommentedBody({ thread, message, q, onFile, children }: { thread: InboxThread; message: InboxMessageWire; q: InboxQuestion; onFile: (fileId: string, focus: string | null, set: string | null) => void; children: (comments: NonNullable<MessageBodyProps['comments']>) => ReactNode }) {
  const card = useRef<HTMLDivElement | null>(null);
  const comments = usePassedUpComments({ thread, message, q, card, openFile: (file, focus, set) => onFile(file.id, focus, set) });
  const { list, records } = comments.chip;
  return (
    <div ref={card}>
      <CommentPictures thread={thread.thread_id} records={comments.records}>{children(comments.body)}</CommentPictures>
      {records.length > 0 && (
        <div className="ib-dm-comments" data-decision-comments="">
          <button type="button" className="ib-comments-link" data-draft-comments="" aria-expanded={!!list} onClick={() => comments.chip.onList(list ? null : { at: null })}>
            {records.length === 1 ? '1 comment' : `${records.length} comments`}
          </button>
          {list && <AnnotationsList {...comments.chip} at={list.at} press={list.press} onClose={() => comments.chip.onList(null)} />}
        </div>
      )}
    </div>
  );
}

export interface DecisionCardProps {
  reviewThread?: ReactNode;
  decision: InboxDecision;
  /** The thread's copy of the decision's message, read from the thread: null until it is there (the card waits). */
  body: CardBody | null;
  /** A permission uses the thread's direct answer buttons, never draft choices. */
  permission?: ReactNode;
  /** The thread could not be read (every try failed): the card says so, with Try again, never "Reading…" forever. */
  readFailed?: boolean;
  onReadAgain?: () => void;
  /** The banner over the card when the agent replaced the question on screen. */
  banner?: ReactNode;
  /** The pick just made (the stamp): the card shows it while it leaves. */
  stamp: QuestionAnswer | 'done' | 'cant' | null;
  /** A change to this question's answer (its draft). `pointer`: made by a click or a tap, not typed or by the keyboard. */
  onPick: (key: string, answer: QuestionAnswer | null, pointer: boolean) => void;
  /** An action item's Done, or Can't do it with the reason. */
  onAction: (mark: { outcome: 'done' | 'cant'; note?: string }) => void;
  /** The reason under "Can't do it…", a draft the dialog keeps (reasonDrafts.ts): '' when none. */
  reason?: string;
  /** The person typed the reason. */
  onReason?: (text: string) => void;
  /** An attached file opens beside the thread while Decide is tucked away. */
  onOpenThread: (fileId: string) => void;
  /** The line "51 files in this message": the thread opens on the message itself, the dialog in its pill. */
  onOpenMessage: () => void;
  /** A file the message names, opened beside the thread as from the thread's card. */
  onOpenFileRef: (ref: FileRef) => void;
  /** A picture opens in the dialog's viewer. */
  onImage: (pictures: LightboxPicture[], index: number) => void;
  /** A captured picture of the thread: its full screen viewer, with its comments and the pen. */
  onPicture: (fileId: string, focus?: string | null, set?: string | null) => void;
  /** A picture choice's zoom: the viewer over the question's choices, on the choice zoomed. */
  onOptionSet: (key: string, choice: number, card?: QuestionPictureSet) => void;
  /** "Try prototype": the question's pages open in the prototype window, over the dialog. */
  onTryPrototype: (key: string, question: PrototypeQuestion) => void;
  /** Escape walked out of a field the card opened: report it so the dialog does not close too. */
  fieldOpenRef: { current: (() => boolean) | null };
  /** A reply already took this answer (Previous reached it): drawn read only. */
  sent?: boolean;
  /** Its group's reply is on its way: drawn read only until it lands (a pick would race the Send). */
  sending?: boolean;
  /** In the Inbox queue the action stays visible until the person presses Send. */
  staged?: InboxQuestion['action_result'];
}

/** The explanation above a card holds no question, so there is nothing to answer in it. */
const NO_ANSWERS: MessageBodyProps['answers'] = new Map();
const noop = () => {};
const noFooter = () => null;


/** A part of the explanation: a drawn one stands in its own box. */
const Part = ({ drawn, children }: { drawn: boolean; children: ReactNode }) => drawn ? <DrawBox>{children}</DrawBox> : <div>{children}</div>;
export function DecisionCard(props: DecisionCardProps) {
  const { decision } = props;
  const q = decision.question;
  const refRepo = useRefRepo(decision.message.repo !== undefined ? decision.message.repo : (decision.thread.project.repo ?? null));
  // A bare `@name` in the prompt and the context links by who asked, as in the thread (mentionLinks.ts).
  const refUserLink = useMentionLink(decision.message.author, refRepo);
  const kind = readInboxQuestionKind(q.kind);
  const promptId = useId();
  const promptRef = useRef<HTMLHeadingElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const reason = props.reason ?? '';
  const [field, setField] = useState<'none' | 'cant'>(reason.trim() ? 'cant' : 'none');
  const FieldTools = useContext(QuestionOtherToolsContext);
  // What the agent wrote about this question above its card, drawn as in the thread.
  const prose = useMemo(() => (props.body ? questionProse(props.body.message.body, q.key) : ''), [props.body, q.key]);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const [reasonBusy, setReasonBusy] = useState(false);
  // A reason saved earlier (read back as the card shows) opens its field, the words in it.
  const hasReason = reason.trim() !== '';
  useEffect(() => {
    if (hasReason) setField('cant');
  }, [hasReason]);
  const locked = props.sent === true || props.sending === true;
  // A thing the question lists to look at, open beside it in the dialog (DecisionLook.tsx).
  const { look, setLook, looksHost, closeLook, rowAt } = useDecisionLook(decision.id, articleRef, props.body);
  const stacked = useLookStacked();
  const lookPane = look && props.body && (
    <DecisionLookPane
      open={look}
      place={props.body}
      onStep={(index) => setLook({ ...look, index })}
      onClose={closeLook}
      isUnavailable={(index) => rowAt(index)?.hasAttribute('data-question-look-unavailable') === true}
      // A thing the viewer cannot show opens as its row always did (beside the thread).
      onOpenOwn={(index) => {
        setLook(null);
        requestAnimationFrame(() => rowAt(index)?.click());
      }}
    />
  );
  /** Pressed with a pointer since the last key: a pick by a click or a tap moves the queue on, one by the keyboard does not. */
  const pointer = useRef(false);
  useEffect(() => {
    // A key pressed with nothing focused (after a click on blank space) never passes through the card.
    const keyed = () => (pointer.current = false);
    window.addEventListener('keydown', keyed, true);
    return () => window.removeEventListener('keydown', keyed, true);
  }, []);
  /** The thread's question part (parts/MessageBody), with the thread's comments when it has them (CommentedBody). */
  const questionPart = (comments: MessageBodyProps['comments'], leave?: () => void) => {
    // Enlarged, what opens elsewhere in Decide closes the dialog first, and a pick stays there instead of moving on.
    const first = <A extends unknown[]>(open: (...args: A) => void) => (leave ? (...args: A) => (leave(), open(...args)) : open);
    return props.body && (
      <MessageBody
        message={props.body!.message}
        onlyQuestion={q.key}
        drawnAbove={prose}
        hideQuestionStatus={!!props.reviewThread && q.state === 'open'}
        projectRoot={props.body!.projectRoot}
        repo={props.body!.repo}
        readOnly={locked}
        answers={props.body!.answers}
        onPick={(key, answer) => props.onPick(key, answer, !leave && pointer.current)}
        footerFor={props.body!.footerFor}
        onOpenAttachment={first((attachment: InboxAttachment) =>
          attachment.kind === 'image' ? props.onPicture(attachment.id) : props.onOpenThread(attachment.id)
        )}
        onOpenFileRef={first(props.onOpenFileRef)}
        onOpenInlineImage={first((image: { id: string }) => props.onPicture(image.id))}
        // A picture not captured yet (a choice's zoom too) opens in the same viewer, never the page's lightbox behind the dialog.
        onOpenUncapturedImage={first((src: string, alt: string) => props.onImage([{ name: alt || 'image', src }], 0))}
        pictureComments
        onOpenPictures={first((set: { pictures: LightboxPicture[]; index: number }) => props.onImage(set.pictures, set.index))}
        onOpenOptionSet={first(props.onOptionSet)}
        onTryPrototype={author.kind === 'agent' ? first(props.onTryPrototype) : undefined}
        looksHost={leave ? { ...looksHost, open: (index, looks) => { const open = looksHost.open?.(index, looks); return open ? first(open) : null; } } : looksHost}
        comments={comments}
      />
    );
  };

  // Escape is one layer at a time: focus in a field lets go of it first (the words stay, saved as the draft).
  props.fieldOpenRef.current = () => {
    // A phone's back reaches Decide alone: the enlarged question over the card goes first.
    const enlarged = articleRef.current?.closest('dialog')?.querySelector<HTMLElement>('[data-question-enlarged] [data-question-enlarged-close]');
    if (enlarged) {
      enlarged.click();
      return true;
    }
    // A thing open in the viewer closes first, focus back on its row; the next Escape is the dialog's.
    if (look) {
      closeLook();
      return true;
    }
    const active = typeof document === 'undefined' ? null : document.activeElement;
    const inField = (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && active.type === 'text')) && articleRef.current?.contains(active) === true;
    if (field === 'cant' && !reason.trim()) {
      setField('none');
      focusPrompt();
      return true;
    }
    if (inField) {
      focusPrompt();
      return true;
    }
    return false;
  };

  /** Focus on the card's prompt: the thread card's own prompt, or the action item's heading. */
  const focusPrompt = () => {
    const card = articleRef.current?.querySelector<HTMLElement>('fieldset[data-question-key]');
    const prompt = card?.getAttribute('aria-labelledby') ? document.getElementById(card.getAttribute('aria-labelledby')!.split(' ')[0]!) : null;
    const target = prompt ?? promptRef.current ?? articleRef.current;
    if (target && !target.hasAttribute('tabindex')) target.tabIndex = -1;
    target?.focus({ preventScroll: true });
  };
  const bodyReady = props.body !== null;
  useEffect(() => {
    focusPrompt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decision.id, bodyReady]);

  const author = decision.message.author;
  const name = agentName(author);
  // The message's other files: one quiet line, never a chip (cardFiles.ts); none, no line.
  const around = useMemo(() => (props.body ? questionAround(props.body.message.body, q.key).map((item) => item.src.replace(/^<(.*)>$/s, '$1')) : []), [props.body, q.key]);
  const filesLine = cardFilesLine(decisionCardFiles(decision, { root: props.body?.projectRoot, base: props.body?.message.base_path, around }).length);

  return (
    <article
      className="ib-dm-card"
      aria-labelledby={kind === 'action' ? promptId : undefined}
      aria-label={kind === 'action' ? undefined : `${name}: ${q.prompt}`}
      data-decision-card={decision.id}
      data-kind={kind}
      ref={articleRef}
      data-stamped={props.stamp ? '' : undefined}
      data-sent={locked ? '' : undefined}
      onPointerDownCapture={() => (pointer.current = true)}
    >
      {props.banner}
      {/* On a phone the viewer is drawn above the card: first in the page too, so Tab goes as the eye does. */}
      {stacked && lookPane}
      <div className="ib-dm-main">
        {props.reviewThread}
        {kind !== 'action' ? (
          <>
            {!isPermissionDecision(decision) && (props.body ? prose && (
              <FoldedProse key={decision.id} cardHasContext={!!q.context?.trim()}>
                {proseParts(prose).map((part, i) => (
                  <Part key={i} drawn={part.drawn}>
                    <MessageBody
                      message={{ ...props.body!.message, body: part.text }}
                      projectRoot={props.body!.projectRoot}
                      repo={props.body!.repo}
                      readOnly
                      answers={NO_ANSWERS}
                      onPick={noop}
                      footerFor={noFooter}
                      onOpenAttachment={(attachment: InboxAttachment) =>
                        attachment.kind === 'image' ? props.onPicture(attachment.id) : props.onOpenThread(attachment.id)
                      }
                      onOpenFileRef={props.onOpenFileRef}
                      onOpenInlineImage={(image) => props.onPicture(image.id)}
                      onOpenUncapturedImage={(src, alt) => props.onImage([{ name: alt || 'image', src }], 0)}
                      pictureComments
                      onOpenPictures={(set) => props.onImage(set.pictures, set.index)}
                    />
                  </Part>
                ))}
              </FoldedProse>
            ) : decision.message.excerpt && <p className="ib-dm-excerpt">{decision.message.excerpt}</p>)}
            {props.permission ?? (props.body && !isPermissionDecision(decision) ? (
              <div className="ib-dm-qcard" data-decision-question="">
                <DontAskCards message={props.body.message} on>
                <QuestionPictures thread={decision.thread.id}>
                <QuestionEnlarge draw={(_key, leave) => questionPart(undefined, leave)}>
                {props.body.thread ? (
                  <CommentedBody thread={props.body.thread} message={props.body.message} q={q} onFile={props.onPicture}>
                    {(comments) => questionPart(locked ? undefined : comments)}
                  </CommentedBody>
                ) : (
                  questionPart(undefined)
                )}
                </QuestionEnlarge>
                </QuestionPictures>
                </DontAskCards>
              </div>
            ) : props.readFailed ? (
              <div className="ib-dm-loading" role="alert" data-decision-question-failed="">
                Couldn&apos;t read the question.{' '}
                <button type="button" className="ib-dm-lnk" onClick={props.onReadAgain}>
                  Try again
                </button>
              </div>
            ) : (
              <div className="ib-dm-loading" data-decision-question-loading="">
                Reading the question…
              </div>
            ))}
          </>
        ) : (
          <>
            <h2 id={promptId} ref={promptRef} tabIndex={-1} className="ib-dm-prompt" data-decision-prompt="">
              <RefUserLinksContext.Provider value={refUserLink}>
                <InlineMarkdown githubRepo={refRepo?.display} repoHost={refRepo?.host} text={q.prompt} />
              </RefUserLinksContext.Provider>
            </h2>
            {q.stopped !== null && (
              <p className="ib-dm-stop" data-decision-stopped="">
                <Icon name="warn" size={16} />
                <span>Stopped{q.stopped ? `: ${q.stopped}` : ''}</span>
              </p>
            )}
            {q.holds_up.length > 0 && (
              <p className="ib-dm-hold">
                <Icon name="clock" size={16} />
                <span>Holds up {q.holds_up.join(', ')}</span>
              </p>
            )}
            {decision.message.excerpt && <p className="ib-dm-excerpt">{decision.message.excerpt}</p>}
            <ContextMarkdown
              className="ib-body ib-dm-ctx"
              data-decision-context=""
              markdown={contextWithout(q.context ?? '')}
              messageId={decision.message.id}
              sender={{ author: decision.message.author, inline_images: decision.pictures.inline, picturesOnly: true }}
              refRepo={refRepo}
              refUserLink={refUserLink}
              onImage={(src, alt) => props.onImage([{ name: alt || 'image', src }], 0)}
            />
          </>
        )}
        {/* No chip for the message's other files (the owner, 2026-12-01, "One quiet line"): what the question draws in
            place stays in the question card, the rest is one line that opens the thread on the message. */}
        {filesLine && props.body && (
          <div className="ib-dm-refs">
            <button type="button" className="ib-dm-files" data-decision-files="" onClick={props.onOpenMessage}>
              {filesLine}
            </button>
          </div>
        )}

        {kind === 'action' && locked && (
          <p className="ib-dm-sentline" data-decision-sent={props.sending && !props.sent ? undefined : ''} data-decision-sending={props.sending && !props.sent ? '' : undefined}>
            <Icon name={props.sending && !props.sent ? 'clock' : 'check'} size={16} />
            <span>
              <b>{props.sending && !props.sent ? 'Sending' : 'Sent'}</b> · {q.action_result?.outcome === 'cant' ? "Can't do it" : q.action_result?.outcome === 'skip' ? 'Skipped' : 'Done'}
            </span>
          </p>
        )}
        {kind === 'action' && !locked && (
          <div className="ib-dm-answers">
            <div className="ib-dm-action">
              {q.action?.where_url && (
                <a className="ib-btn" href={q.action.where_url} target="_blank" rel="noopener noreferrer">
                  Open {q.action.where ?? 'link'}
                  <Icon name="external" size={14} />
                </a>
              )}
              {q.action?.run && (
                <div className="ib-dm-run">
                  <code>{q.action.run}</code>
                  <button type="button" className="ib-btn ib-sm" onClick={() => void navigator.clipboard?.writeText(q.action?.run ?? '')}>
                    Copy
                  </button>
                </div>
              )}
              {props.staged && (
                <p className="ib-dm-sentline" role="status">
                  <b>Draft</b> {props.staged.outcome === 'cant' ? "Can't do it" : props.staged.outcome === 'skip' ? 'Skipped' : 'Done'}
                  {props.staged.note && <span>{props.staged.note}</span>}
                </p>
              )}
              <div className="ib-dm-actbtns">
                <button type="button" className="ib-btn ib-pri" data-decision-done="" onClick={() => props.onAction({ outcome: 'done' })}>
                  Done
                </button>
                <button type="button" className="ib-btn" data-decision-cant="" aria-expanded={field === 'cant'} onClick={() => setField(field === 'cant' ? 'none' : 'cant')}>
                  Can&apos;t do it…
                </button>
              </div>
              {field === 'cant' && (
                <div className="ib-dm-field">
                  <label className="ib-dm-flabel" htmlFor={`${promptId}-cant`}>
                    Why can&apos;t you? {name} gets this word for word.
                  </label>
                  <div className="ib-field-box">
                    <textarea ref={reasonRef} id={`${promptId}-cant`} className="ib-dm-ta" rows={2} value={reason} onChange={(event) => props.onReason?.(event.target.value)} autoFocus />
                    {FieldTools && <FieldTools textareaRef={reasonRef} onBusyChange={setReasonBusy} />}
                  </div>
                  {/* Save, not Send: the mark waits in the draft with the reason until the dialog's Send. */}
                  <button type="button" className="ib-btn ib-pri ib-sm" data-decision-cant-save="" disabled={reasonBusy || !reason.trim()} onClick={() => props.onAction({ outcome: 'cant', note: reason.trim() })}>
                    Save
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {!stacked && lookPane}
      {props.stamp && (
        <div className="ib-dm-stamp" aria-hidden="true">
          <Icon name="check" size={18} />
          {props.stamp === 'done' ? 'Done' : props.stamp === 'cant' ? "Can't do it" : answerWords(props.stamp)}
        </div>
      )}
    </article>
  );
}
