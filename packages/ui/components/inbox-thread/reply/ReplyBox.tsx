/**
 * The thread's open reply box, drawn from props (`ReplyBoxProps`, types.ts). What it shows comes in, what the person
 * does goes out as callbacks: the words, the draft, the files, voice and the Send stay with the host (the controller,
 * useReplyComposer.tsx, or the Inbox's Thread.tsx), which renders this where the open box goes in its foot. The markup
 * is the Inbox's box as it was inline in Thread.tsx, element for element (the Inbox's replyBoxParity.test.tsx holds it).
 *
 * From the top: after a conflict its line and choice, or a saved draft offered; a take back's note; a replaced
 * question's notice; on a phone the Draft line; then the box (× to close, the quoted message, the words and what goes
 * with them in one scrolling region, "Not saved" on a computer, a phone's summary line, the row with Send), the
 * skip's spoken line, and the live-session choice or the error line under it.
 *
 * What the box draws of the host's comes as `parts` (`ReplyBoxParts`): the file tiles, the + menu, the answers and
 * actions, the quote line, the summary, the draft lines, the take back note, a phone's recipient control and the
 * agent marks. Each one absent is not drawn, and its code is not loaded. Its own words are `words` (`REPLY_BOX_WORDS`
 * by default, the Inbox's). With no parts it draws the field, the recipient chip, Send, Skills and the microphone when
 * the host gives them, and the bin.
 */
import { Icon } from '../icons';
import { Tip } from '../Tip';
import { ReplyTextField } from '../field/ReplyTextField';
import { ReplyBoxRecipientControl } from './recipients/ReplyBoxRecipients';
import { focusReplyFromBox, REPLY_FILES_SUMMARY_FROM } from './replyBoxFocus';
import { caretToEndOnFirstFocus } from './replyCaret';
import { ChatRow } from './ChatRow';
import { ReplyRow } from './ReplyRow';
import type { ReplyBoxParts, ReplyBoxProps, ReplyBoxWords, ReplyMentionsScope } from './types';
import { REPLY_BOX_WORDS } from './words';

const NO_PARTS: ReplyBoxParts = Object.freeze({});

/** The defaults with a host's words over them (a key left undefined keeps its default); the defaults while none. */
function boxWords(words: Partial<ReplyBoxWords> | undefined): ReplyBoxWords {
  if (!words) return REPLY_BOX_WORDS;
  return { ...REPLY_BOX_WORDS, ...Object.fromEntries(Object.entries(words).filter(([, value]) => value !== undefined)) };
}

export function ReplyBox<Scope extends ReplyMentionsScope = ReplyMentionsScope>({
  variant,
  phone,
  threadId,
  mentions,
  offerShown,
  onRestoreDraft,
  conflict,
  takeBack,
  changedNotice,
  onJump,
  draftStamp,
  draftAboveRef,
  draftNotSaved,
  draftFailed = false,
  dropOver,
  dropHandlers,
  onPaste,
  onClose,
  quote,
  quotedMessage,
  onRemoveQuote,
  scrollRef,
  replyText,
  sendingWords,
  textRef,
  voice,
  replyToNames,
  placeholder,
  askerNoteId,
  recipients,
  skills,
  tags,
  onChange,
  onFieldKeyDown,
  enterPicks,
  files,
  onRemoveFile,
  onPutBackFile,
  onAttachFiles,
  onCanvas = null,
  onShowFiles,
  draftAnswers,
  draftActions,
  replySkip,
  dropped,
  comments,
  replySummaryShown,
  chips,
  fold,
  onFold,
  fitKey,
  routeChoiceOpen,
  routeChoice,
  sending,
  sendRef,
  sendAria,
  onSend,
  onSendWhileUploading,
  onDiscardDraft,
  errorLine,
  aside,
  away = false,
  parts = NO_PARTS,
  words,
  textSize,
}: ReplyBoxProps<Scope>) {
  const { FileTiles, PlusMenu, Answers, Actions, QuoteLine, Summary, DraftOffer, DraftHead, TakeBackNote, SendWrap } = parts;
  const w = boxWords(words);
  const recipientPill = recipients ? <ReplyBoxRecipientControl phone={phone} recipients={recipients} parts={parts} words={words} /> : null;
  // A file still uploading holds the Send back, whatever the host's own Send does.
  const pressSend = () => (files.some((file) => file.state === 'uploading') ? onSendWhileUploading() : onSend());
  const chat = variant?.kind === 'chat';
  const close = (
    <Tip content={w.closeTip}>
      <button type="button" className="ib-rclose" aria-label={w.closeLabel} data-reply-close="" onClick={() => onClose()}>
        <Icon name="chevD" size={phone ? 20 : 16} />
      </button>
    </Tip>
  );
  // The answers and action items this reply carries. A chat draws them over its field, so they never share its room.
  const carried =
    (draftAnswers.length > 0 && Answers) || (draftActions.length > 0 && Actions) ? (
      <>
        {draftAnswers.length > 0 && Answers && <Answers answers={draftAnswers} onJump={onJump} chat={chat} />}
        {draftActions.length > 0 && Actions && <Actions actions={draftActions} onJump={onJump} compact={chat} />}
      </>
    ) : null;
  // The field, the scroller and the controls stay mounted as the message grows.
  const editor = (
    <div className="ib-rscroll" data-reply-scroll="" ref={scrollRef}>
      <ReplyTextField<Scope>
        replyText={replyText}
        mentionThread={threadId}
        mentionScope={mentions}
        sendingWords={sendingWords}
        textareaRef={textRef}
        voice={voice?.handle}
        voiceParts={voice?.parts}
        voiceNoteGlide
        ariaLabel={w.replyTo(replyToNames)}
        ariaDescribedBy={[askerNoteId, conflict !== null ? conflict.id : null].filter(Boolean).join(' ') || undefined}
        placeholder={placeholder}
        rows={chat ? 1 : 2}
        lead={phone || chat ? undefined : recipientPill}
        destination={w.destination}
        skills={!!skills}
        skillFilter={skills?.filter}
        commands={skills?.commands}
        tags={tags}
        parts={parts.field}
        words={words}
        onChange={(text) => onChange(text)}
        onKeyDown={onFieldKeyDown}
        enterPicks={enterPicks}
      />
      {files.length > 0 && FileTiles && (
        <div className="ib-rfiles" data-reply-files="">
          <FileTiles
            key={threadId}
            files={files}
            onAttachFiles={onAttachFiles}
            onRemove={(key) => {
              onRemoveFile(key);
              // The × goes with its tile: focus stays in the reply.
              textRef.current?.focus();
            }}
            onPutBack={(key) => onPutBackFile(key, textRef.current)}
          />
        </div>
      )}
      {!chat && carried}
    </div>
  );
  const bare = routeChoiceOpen ? null : (
    <button type="button" className="ib-btn ib-pri ib-rsend" ref={sendRef} data-reply-send="" onClick={pressSend} disabled={sending || !!voice?.handle.busy || !!voice?.handle.others.busy} aria-keyshortcuts={sendAria}>
      {/* While it sends the spinner takes the word's place and Send keeps its width, so nothing beside it moves. */}
      {sending && <span className="ib-spin" aria-hidden="true" />}
      {/* A phone: the round arrow; the word stays as the button's name. */}
      {phone && <Icon name="arrowUp" size={20} className="ib-rsend-i" />}
      <span className="ib-rsend-w">{w.send}</span>
    </button>
  );
  const send = bare && SendWrap ? <SendWrap send={bare} phone={phone} /> : bare;
  const chatAction = chat && !routeChoiceOpen && variant.action && SendWrap ? <SendWrap send={variant.action} phone={phone} /> : chat && !routeChoiceOpen ? variant.action : null;
  const clip = onAttachFiles && PlusMenu ? (
    <PlusMenu iconSize={phone || chat ? 20 : 16} phone={phone} onCanvas={onCanvas} onFiles={onAttachFiles} onSkills={chat ? skills?.onOpen : undefined} />
  ) : null;
  const mic = voice ? <voice.parts.MicButton voice={voice.handle} phone={phone} separateFinish={chat} /> : null;
  const status = voice ? <voice.parts.StatusLine voice={voice.handle} phone={phone} /> : null;
  const fileCount = files.length >= REPLY_FILES_SUMMARY_FROM ? (
    <button type="button" className="ib-rchip ib-rfilesn" data-reply-files-count="" aria-label={w.filesCountLabel(files.length)} onClick={onShowFiles}>
      <Icon name="clip" size={13} />
      {w.filesCount(files.length)}
    </button>
  ) : null;
  const summary = Summary ? <Summary skip={replySkip} dropped={dropped} comments={comments ? { ...comments, list: comments.list?.card ? null : comments.list } : null} /> : null;
  const notSaved = draftNotSaved ? (
    <div className="ib-rnote" data-reply-note="">
      {draftStamp}
    </div>
  ) : null;
  return (
    <>
      {/* Above the box (approval "inbox-reply-recipient"): after a conflict its line and choice, and on a phone the
          Draft line (below). On a computer nothing else. */}
      {!away && offerShown && DraftOffer && <DraftOffer onRestore={onRestoreDraft} />}
      {!away && conflict !== null && DraftHead && <DraftHead conflict={conflict} />}
      {!away && TakeBackNote && <TakeBackNote state={takeBack} />}
      {!away && changedNotice}
      {/* On a phone "Draft  Saved 4:51 PM  Discard" sits above the box, at the right, once something is saved.
          While the live-session choice stands in for the box's Send it goes, as a computer's bin does, so
          Discard cannot close the box under the choice. */}
      {phone && !chat && !routeChoiceOpen && (
        <div className="ib-draft-above" data-draft-above="" hidden={away} ref={draftAboveRef}>
          {draftStamp}
        </div>
      )}
      <div
        className="ib-rbox"
        data-variant={variant?.kind}
        hidden={away}
        data-drop-over={dropOver ? '' : undefined}
        data-draft-failed={draftFailed ? '' : undefined}
        {...dropHandlers}
        // A press beside the text (the row of chips under it) puts the caret in the reply.
        onMouseDown={(event) => focusReplyFromBox(event, textRef.current)}
        // A box put back holding words has its caret at their start: its first focus by a key lands after them.
        onFocus={(event) => caretToEndOnFirstFocus(event.target, textRef.current)}
        // A paste that carries files (a screenshot, a copied image) attaches them; text pastes as text.
        onPaste={onPaste}
      >
        {!chat && close}
        {/* The message the words answer (approval "inbox-reply-quote"): one quiet line over them, × drops it. */}
        {quote && quotedMessage && QuoteLine && <QuoteLine message={quotedMessage} words={quote.words} phone={phone} onRemove={onRemoveQuote} />}
        {/* The words, files, answers and actions scroll in one region capped near half the window (decision D1), so
            the row with Send under it is always in view however much the reply holds. */}
        {!chat && editor}
        {/* Words too long for a draft say so by the bin on a computer (a phone: in the Draft line above the box; a chat: over its row). */}
        {chat && notSaved}
        {/* A phone: what goes with the reply, on one quiet line over the row (who gets it is in the row). */}
        {phone && !chat && Summary && (
          <div className="ib-rline" data-reply-line="" data-empty={replySummaryShown ? undefined : ''}>
            <Summary skip={replySkip} dropped={dropped} comments={comments} />
          </div>
        )}
        {chat ? (
          <ChatRow
            phone={phone}
            action={chatAction}
            tools={variant.tools}
            editor={editor}
            clip={clip}
            mic={mic}
            status={status}
            files={sending ? null : fileCount}
            pill={recipientPill}
            summary={replySummaryShown ? summary : null}
            hint={skills?.noneHint ? w.noSkills : null}
            carried={carried}
          />
        ) : (
          <ReplyRow
            phone={phone}
            keepOpen={replySkip.keepOpen}
            fold={fold}
            onFold={onFold}
            fitKey={fitKey}
            textSize={textSize}
            send={send}
            clip={clip}
            skills={
              skills ? (
                <Tip content={w.skillsTip}>
                  <button type="button" className="ib-ricon" aria-label={w.skillsLabel} data-reply-skills="" onClick={skills.onOpen}>
                    <Icon name="cube" size={phone ? 20 : 16} />
                  </button>
                </Tip>
              ) : null
            }
            mic={mic}
            status={status}
            files={fileCount}
            chips={chips}
            // The comments list the full-screen card draws is not open in the box.
            summary={summary}
            pill={phone ? recipientPill : null}
            aside={phone ? aside : <>{aside}{notSaved}</>}
            hint={skills?.noneHint ? w.noSkills : null}
            discard={
              // While the live-session choice is open it stands in for Send and the bin, as it did for Send's
              // row, so nothing can close the box under it. After a conflict the bin is "Discard mine": the
              // other window's draft is never deleted from here.
              phone || routeChoiceOpen ? null : conflict !== null ? (
                <Tip content={w.discardMineTip}>
                  <button type="button" className="ib-ricon ib-rdiscard" aria-label={w.discardMineLabel} data-reply-discard="" onClick={conflict.onDiscard}>
                    <Icon name="trash" size={16} />
                  </button>
                </Tip>
              ) : (
                <Tip content={w.discardTip}>
                  <button type="button" className="ib-ricon ib-rdiscard" aria-label={w.discardLabel} data-reply-discard="" onClick={onDiscardDraft}>
                    <Icon name="trash" size={16} />
                  </button>
                </Tip>
              )
            }
          />
        )}
        {dropOver && (
          <div className="ib-rdrop" aria-hidden="true" data-box-drop="">
            <Icon name="clip" size={18} />
            {w.dropToAttach}
          </div>
        )}
      </div>
      <div className="ib-sr" role="status">
        {away || replySkip.keepOpen ? '' : w.skipped(replySkip.count)}
      </div>
      {!away && (routeChoiceOpen ? routeChoice : errorLine)}
    </>
  );
}
