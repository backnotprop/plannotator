/**
 * The Inbox's one composer field (approval "inbox-skill-references"): the
 * reply box, New message, and compose (a message the person starts) all
 * render this. It is Plannotator's comment composer field, unchanged in
 * behavior: the `/` and `$` skill picker at the start of a word
 * (`useSkillReferenceAutocomplete`, `SkillReferenceMenu`), the highlight
 * layer that paints a reference (`ComposerTokenTextarea`, a dotted underline
 * on a human-only skill), and the quiet "Includes skill instructions" line
 * under it. The text stays plain: `$write-better` is the reference, and the
 * Send composes the block (skills.ts).
 *
 * With `tags` (the reply box; approval "inbox-tag-agents"), `@` at the start
 * of a word opens the agent picker (TagPicker), driven by ui's
 * `useMentionAutocomplete` with agents offered: a pick becomes a readable
 * `@Pi` chip in the text, and the field reports the sessions still tagged.
 * Under the field, "Goes to" and the heads-ups (TagNotes).
 *
 * Keys: the pickers see a key first and take only what it was aimed at (a
 * row arrowed onto, Escape with a picker open), so Enter, Tab and Mod+Enter
 * keep their meaning and the host's own `onKeyDown` gets everything else.
 * Where the host's Enter sends (`enterPicks`), a row is active once a letter is typed, so Enter picks it instead.
 * With no skills installed (or the route missing) `/` and `$` are plain text.
 *
 * Where a picker (`/`, `#` or `@`) opens: never inside the field's own boxes (FloatingSkillMenu portals it out, so no
 * scrolling foot or stacking context can cut or cover it; #3427). By default it hangs off the field's own box (the
 * reply box, two lines tall, so that is at the caret), inside the room the person really sees (the visual viewport,
 * under the thread's header). A tall field in a modal dialog (compose) passes `caretMenu`: the picker then opens at
 * the caret's line, kept inside the box `caretMenu.bounds` names (compose: the viewport on a desktop, so it floats
 * over the footer; the sheet above its footer on a phone).
 *
 * This file loads no voice code: voice's parts (attaching the session, the note under the words, the painted caret)
 * come in as `voiceParts`. The host's other pieces come in as `parts` (`FieldParts`): the `@` picker and its notes,
 * thread mentions, the skill row's icon. Absent, `@` is plain text, the words take no thread mentions and the skill
 * list draws its own icon. The Inbox's old path (packages/inbox/components/ComposerFieldBase.tsx) passes its own;
 * its composers render `InboxComposerField` (ComposerField.tsx), which also passes VoiceMic.tsx's voice parts.
 */
import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ComposerTokenTextarea } from '../../ComposerTokenTextarea';
import { HumanOnlySkillNotice, SkillReferenceMenu } from '../../SkillReferenceMenu';
import { useMentionAutocomplete } from '../../../hooks/useMentionAutocomplete';
import { useSkillReferenceAutocomplete } from '../../../hooks/useSkillReferenceAutocomplete';
import type { SkillCatalogEntry } from '../../../utils/skillReferences';
import type { MentionPerson, MentionSource } from '../../../utils/mentions';
import { holdsImeEscape, isImeCompositionKey } from '../../../utils/commentSubmitKey';
import type { ComposerCommand, FieldMentionReader, FieldMentionsHost, FieldParts, FieldTags, FieldThreadMentions, FieldThreadPicker, FieldThreadPickerHost, FieldVoiceHandle, FieldVoiceParts, FieldWords, ReplyMentionsScope } from '../reply/types';
import { REPLY_BOX_WORDS } from '../reply/words';
import { caretAnchor, caretLineRect, fieldAnchor, fieldInSight, phoneSkillListHeight, seenBox, skillListRoom, visibleBox, type AnchorBox, type VerticalBox } from './caretMenu';
import { isPhone } from './phone';
import { inboxSkillFilter } from './skillFilter';
import { hashtagMenuLeft, useHashtagPicker, useInitiativeTags } from './hashtags';
import { FieldLead } from './FieldLead';

/** The chip class a tag gets in the composer's highlight layer (inbox.css: colour, background and box-shadow only). */
export const TAG_TOKEN_CLASS = 'ib-tg-tok';

export interface CaretMenuOptions {
  /** Which side of the caret's line the picker tries first. */
  prefer: 'above' | 'below';
  /** The box the picker stays inside, in viewport coordinates. */
  bounds: () => VerticalBox | null;
  /** Cap on the list's height (a phone's 4½ rows). */
  maxListHeight?: number;
}

/** `Scope`: the mentions scope `mentionScope` is and `parts.useThreadMentions` takes (`FieldParts`). */
export interface ComposerFieldProps<Scope extends ReplyMentionsScope = ReplyMentionsScope> {
  value: string;
  /** The words are out of the field while they are sent, and may come back: their tags wait with them. */
  wordsAway?: boolean;
  /** Which text this is, for a field that swaps between two (`useMentionAutocomplete`). */
  textKey?: object;
  onChange: (value: string) => void;
  /** The host's keys (Mod+Enter sends, Escape closes); called only for keys the picker did not take. */
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  /**
   * The host's plain Enter sends (a coordinator's chat): a list open on a name being typed has its first row active, so
   * Enter takes the row and never sends half a name. Absent: no row until one is arrowed onto, as ever.
   */
  enterPicks?: boolean;
  /** The textarea, for the host's focus calls. */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
  ariaLabel: string;
  ariaDescribedBy?: string;
  /** What the human-only line says the instructions go with: "your reply", "your message". */
  destination: string;
  /** Tag agents with `@` (the reply box), drawn by `parts.tags`. Absent, or no `parts.tags`: `@` is plain text, as before. */
  tags?: FieldTags;
  /** Open the picker at the caret's line, inside the open dialog that holds the field (see the header). */
  caretMenu?: CaretMenuOptions;
  /** Escape closes an open picker first, even before a query was typed (default true: a bare `/` once closed the box too). */
  escapeClosesMenu?: boolean;
  /** Voice dictation: the host's session, whose button sits in the host's toolbar. */
  voice?: FieldVoiceHandle;
  /** What attaches and draws `voice` in the field (the Inbox's: VoiceMic.tsx's `fieldVoiceParts`). Absent: the field draws no voice. */
  voiceParts?: FieldVoiceParts;
  /** The voice note opens and closes in one motion (the reply box, approval "inbox-reply-box"). */
  voiceNoteGlide?: boolean;
  /** False: no skill list, no skills painted, no catalog read (a host with no skills). Default true. */
  skills?: boolean;
  /** Which skills this field offers and paints (skillFilter.ts `inboxSkillFilter`); absent, the thread's (`ThreadSkillFilter`). Keep its identity stable. */
  skillFilter?: (entry: SkillCatalogEntry) => boolean;
  /** Catalog for this composer only, when it addresses its own destination. */
  skillCatalog?: () => Promise<SkillCatalogEntry[]>;
  /** The host's own commands this field lists with the skills after a `/` (`ComposerCommand`). Absent: none. Keep its identity stable. */
  commands?: readonly ComposerCommand[];
  /**
   * The reply box (and full screen's reply): the thread it answers, which takes thread mentions through
   * `parts.useThreadMentions` (the Inbox's replyMentions.tsx, approval "inbox-drag-threads"): a dragged row, the row
   * menu's Mention in reply, a pasted thread link. Absent, or no such part: none.
   */
  mentionThread?: string;
  /**
   * Which of those mentions the field takes (`FieldMentionsHost.reach`). Absent: all, the thread's own reply box. The
   * Inbox's floating drafts pass `typed`: typed `[[` picks and pasted links, while its row menu keeps opening the thread.
   */
  mentionReach?: 'all' | 'typed';
  /**
   * The words answer no thread yet (the Inbox's New message): who they go to. `mentionThread` is then the draft's own
   * id, where its mentions are kept. Absent: a reply, read by its thread's agent.
   */
  mentionReader?: FieldMentionReader;
  /** Where those mentions are kept (the Inbox's threadMentions.ts `createThreadMentions`). Absent: the part's own. Keep its identity stable. */
  mentionScope?: Scope;
  /**
   * Drawn at the start of the field's first line, the words flowing after it (`FieldLead`): the reply box's recipient
   * chip in a thread with several agents. Absent: the field as ever.
   */
  lead?: React.ReactNode;
  /** The field took focus (a video's comment row pauses the film and pins the moment). */
  onFocus?: (event: React.FocusEvent<HTMLTextAreaElement>) => void;
  /** The field's rows: 2 by default (the reply box); a file's one-line comment row passes 1. */
  rows?: number;
  /** The host's own pieces (`FieldParts`). Absent: none of them. Keep its identity stable: a hook part runs on every render. */
  parts?: FieldParts<Scope>;
  /** The field's words (its `@` status); the box hands its own. Absent: the Inbox's (`REPLY_BOX_WORDS`). */
  words?: Partial<FieldWords>;
}

const NO_PEOPLE: readonly MentionPerson[] = [];
/** No thread-mentions part: the words take none, and every key and paste is the field's. */
const NO_THREAD_MENTIONS: FieldThreadMentions = { tokens: [], commit: () => {}, onSelect: () => {}, onKeyDown: () => false, onPaste: () => {}, overlay: null, describedBy: undefined };
const useNoThreadMentions = (_host: FieldMentionsHost): FieldThreadMentions => NO_THREAD_MENTIONS;
/** No thread-picker part: no such list, and no key or caret read goes to one. */
const NO_THREAD_PICKER: FieldThreadPicker = { menu: null, onKeyDown: () => false, onSelect: () => {} };
const useNoThreadPicker = (_host: FieldThreadPickerHost): FieldThreadPicker => NO_THREAD_PICKER;
/** Where no thread says a review happened (New message, compose, a comment): `/review-recheck` is not offered. */
const OUTSIDE_A_REVIEW = inboxSkillFilter(false);
/**
 * The thread's skill rule for the fields under it that name none (`skillFilter`): Thread provides it around the open
 * file, so a comment on an image, a film or a page lists the skills the thread's Send honours (`/review-recheck` once
 * a review happened). Elsewhere, no skill that needs a review.
 */
export const ThreadSkillFilter = createContext<(entry: SkillCatalogEntry) => boolean>(OUTSIDE_A_REVIEW);

export function ComposerFieldBase<Scope extends ReplyMentionsScope = ReplyMentionsScope>({
  value,
  wordsAway = false,
  textKey,
  onChange,
  onKeyDown,
  enterPicks = false,
  textareaRef,
  placeholder,
  ariaLabel,
  ariaDescribedBy,
  destination,
  tags,
  caretMenu,
  escapeClosesMenu = true,
  voice: givenVoice,
  voiceParts,
  voiceNoteGlide = false,
  skills: skillsOn = true,
  skillFilter: ownSkillFilter,
  skillCatalog,
  commands,
  mentionThread,
  mentionScope,
  mentionReach,
  mentionReader,
  lead,
  onFocus,
  rows = 2,
  parts,
  words,
}: ComposerFieldProps<Scope>) {
  // Voice only with what draws it: without its parts the field neither shows nor takes dictation.
  const voice = voiceParts ? givenVoice : undefined;
  const threadSkillFilter = useContext(ThreadSkillFilter);
  const skillFilter = ownSkillFilter ?? threadSkillFilter;
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const attach = useCallback(
    (el: HTMLTextAreaElement | null) => {
      innerRef.current = el;
      if (textareaRef) textareaRef.current = el;
    },
    [textareaRef],
  );
  // The field going away (the box closed, Reply to Comment in full screen) ends the session's run and drops its clip;
  // a host with a `late` keeps a take being transcribed (the Inbox's voiceSession.ts `attach`). The parts attach it:
  // once per session, so a new reading of the same session (its view) attaches nothing again.
  const voiceSession = voice?.session;
  useEffect(() => {
    if (!voice || !voiceParts || !innerRef.current) return;
    return voiceParts.attach(voice, innerRef.current);
  }, [voiceSession]);
  const voiceLive = voice && voiceParts ? voiceParts.hidesCaret(voice) : false;
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Thread mentions (a reply's field only): every change of the words goes through `setText`, so the mentions move with them.
  // A hook part: the same one for the field's life (`parts` keeps its identity).
  const useThreadMentions = parts?.useThreadMentions ?? useNoThreadMentions;
  const threadMentions = useThreadMentions({ threadId: mentionThread ?? '', text: value, fieldRef: innerRef, wrapRef, voiceLive, off: mentionThread === undefined, reach: mentionReach, scope: mentionScope, reader: mentionReader });
  const commitMentions = threadMentions.commit;
  const setText = useCallback(
    (next: string, caret?: number | null, undo = false) => {
      commitMentions(next, caret, undo);
      onChange(next);
    },
    [commitMentions, onChange],
  );
  // The commands as the list's rows: the built-ins' own row ("Plannotator" at its right end), and never a reference.
  const commandRows = useMemo<SkillCatalogEntry[] | undefined>(
    () => (commands?.length ? commands.map((command) => ({ name: command.name, root: 'plannotator', description: command.description, humanOnly: false })) : undefined),
    [commands],
  );
  const runCommand = useCallback((row: SkillCatalogEntry, words: string) => commands?.find((command) => command.name === row.name)?.run(words), [commands]);
  const skills = useSkillReferenceAutocomplete({
    text: value,
    setText,
    textareaRef: innerRef,
    enabled: skillsOn,
    bareEscapeDismisses: escapeClosesMenu,
    catalogFilter: skillFilter,
    catalogSource: skillCatalog,
    commands: commandRows,
    onCommand: runCommand,
    // Plannotator's built-ins are one group at the top of the list (the owner, 2026-11-09), whatever was typed.
    hostRowsFirst: true,
    // A list opens when the person types, not when they delete (the owner, 2026-11-17): Backspace held back over a
    // `/name` or `@name` in the words never pops a list; one open for the name being typed stays through a typo's fix.
    quietOnDelete: true,
    firstActive: enterPicks ? 'unfinished' : false,
  });
  const [announce, setAnnounce] = useState('');
  // `@` tags need both the host's rows (`tags`) and what draws them (`parts.tags`).
  const tagsPart = parts?.tags;
  const options = tagsPart ? tags?.options : undefined;
  const onTagsChange = tags?.onChange;
  const tagsRestore = tags?.restore;
  const tagsFullNames = tags?.fullNames;
  const tagsNone = words?.tagsNone ?? REPLY_BOX_WORDS.tagsNone;
  const tagsCount = words?.tagsCount ?? REPLY_BOX_WORDS.tagsCount;
  const people = useMemo(() => (options && tagsPart ? tagsPart.people(options) : NO_PEOPLE), [options, tagsPart]);
  const source = useMemo<MentionSource | undefined>(
    () =>
      options && tagsPart
        ? {
            people,
            kinds: ['agent'],
            matchDetail: false,
            ...(tagsPart.match ? { match: (query: string, tagged: ReadonlySet<string>) => tagsPart.people(tagsPart.match!(options, query, tagged)) } : {}),
            // Only a bare `@` with nobody to offer says so; a query nobody matches closes the picker (prose after a tag).
            emptyNotice: options.length === 0 ? tagsNone : null,
            tokenClassName: TAG_TOKEN_CLASS,
            onMentionsChange: (ids) => onTagsChange?.(ids),
            ...(tagsRestore && tagsRestore.length > 0 ? { restoreIds: tagsRestore } : {}),
            ...(tagsFullNames ? { fullNames: tagsFullNames } : {}),
            // A session on an older Plannotator: nothing is inserted; say why.
            onPickBlocked: (person) => setAnnounce(`${person.label}: ${tagsPart.updateWords}.`),
          }
        : undefined,
    [options, tagsPart, people, onTagsChange, tagsNone, tagsRestore, tagsFullNames],
  );
  const mention = useMentionAutocomplete({ text: value, setText, textareaRef: innerRef, source, quietOnDelete: true, wordsAway, textKey, firstActive: enterPicks || !!tagsPart?.match });
  // `#` names an initiative (approval "board-hashtags"): the skill list's menu, the skill list's keys.
  const initiativeTags = useInitiativeTags();
  const hash = useHashtagPicker({ text: value, setText, fieldRef: innerRef, tags: initiativeTags, bareEscapeDismisses: escapeClosesMenu, firstActive: enterPicks });
  const hashListboxId = `ib-hash-${useId().replace(/:/g, '')}`;
  const hashMenu = hash.menu && !mention.menu && !skills.menu ? hash.menu : null;
  const [hashShown, setHashShown] = useState(false);
  const hashMenuShown = hashMenu !== null && hashShown;
  // A thread picker on a typed trigger (`parts.threadPicker`, the Inbox's `[[`): a hook part, the same for the field's
  // life. Its list waits while the `@`, `/` or `#` list is open, so only one list has the keys.
  const pickerPart = parts?.threadPicker;
  const useThreadPicker = pickerPart?.use ?? useNoThreadPicker;
  const threadPicker = useThreadPicker({ text: value, fieldRef: innerRef, replyThread: mentionThread, threadMentions, firstActive: enterPicks, reader: mentionReader });
  const threadListboxId = `ib-threads-${useId().replace(/:/g, '')}`;
  const threadMenu = threadPicker.menu && !mention.menu && !skills.menu && !hashMenu ? threadPicker.menu : null;
  const [threadShown, setThreadShown] = useState(false);
  const threadMenuShown = threadMenu !== null && threadShown;
  // The agents can arrive after the person typed `@` (the list is read when the box opens): read the caret then.
  const tagsReady = source !== undefined;
  const readMentionCaret = mention.onSelect;
  useEffect(() => {
    if (tagsReady) readMentionCaret();
  }, [tagsReady, readMentionCaret]);
  const skillListboxId = `ib-skills-${useId().replace(/:/g, '')}`;
  const tagListboxId = `ib-tags-${useId().replace(/:/g, '')}`;
  const notesId = `ib-tagnotes-${useId().replace(/:/g, '')}`;
  const tagged = useMemo(() => (options ? mention.mentions.flatMap((p) => options.filter((o) => o.id === p.id)) : []), [options, mention.mentions]);
  const owner = options?.find((o) => o.owner) ?? null;
  const showNotes = !wordsAway && tagged.some((t) => !t.owner);
  const skillActive = skills.menu?.activeIndex;
  const tagMenu = mention.menu;
  const listboxId = tagMenu ? tagListboxId : hashMenu ? hashListboxId : threadMenu ? threadListboxId : skillListboxId;
  const activeOption =
    tagMenu && tagMenu.activeIndex !== null
      ? `${tagListboxId}-option-${tagMenu.activeIndex}`
      : hashMenu
        ? hashMenu.activeIndex !== null
          ? `${hashListboxId}-option-${hashMenu.activeIndex}`
          : undefined
        : threadMenu
          ? threadMenu.activeIndex !== null
            ? `${threadListboxId}-option-${threadMenu.activeIndex}`
            : undefined
          : !tagMenu && skillActive !== null && skillActive !== undefined
          ? `${skillListboxId}-option-${skillActive}`
          : undefined;
  const select = (index: number) => {
    const person = tagMenu?.items[index];
    const option = person ? options?.find((o) => o.id === person.id) : undefined;
    mention.select(index);
    if (option?.taggable && tagsPart) setAnnounce(tagsPart.pickedWords(option));
  };
  // Whether the skill list is drawn (FloatingSkillMenu draws it only while the field is in sight): its keys and
  // `aria-expanded` follow what the person sees, so arrows never move through a list nobody can see.
  const [skillShown, setSkillShown] = useState(false);
  const skillMenuShown = skills.menu !== null && skillShown;
  const [tagShown, setTagShown] = useState(false);
  const tagMenuShown = tagMenu !== null && tagShown;
  const textarea = innerRef.current;
  const wrap = wrapRef.current;
  const host = textarea ? skillMenuHost(textarea) : null;
  const describedBy = [ariaDescribedBy, showNotes ? notesId : null, threadMentions.describedBy].filter(Boolean).join(' ') || undefined;
  const fieldTokens = hash.tokens.length > 0 || threadMentions.tokens.length > 0 ? [...skills.referenceTokens, ...hash.tokens, ...threadMentions.tokens].sort((a, b) => a.start - b.start) : skills.referenceTokens;
  return (
    <div className="ib-cfield" ref={wrapRef} data-composer-field="" data-voice-live={voiceLive ? '' : undefined} onPaste={threadMentions.onPaste}>
      {skills.menu && !tagMenu && textarea && wrap && host ? (
        <FloatingSkillMenu textarea={textarea} wrap={wrap} host={host} caret={caretMenu ?? null} onShown={setSkillShown}>
          {(boundary, maxListHeight) => (
            <SkillReferenceMenu
              id={skillListboxId}
              items={skills.menu!.items}
              activeIndex={skills.menu!.activeIndex}
              onSelect={skills.select}
              groupHostRows
              rowIcon={parts?.skillRowIcon}
              boundary={boundary}
              prefer={caretMenu?.prefer ?? 'above'}
              maxListHeight={maxListHeight}
            />
          )}
        </FloatingSkillMenu>
      ) : null}
      {hashMenu && textarea && wrap && host ? (
        <FloatingSkillMenu
          textarea={textarea}
          wrap={wrap}
          host={host}
          caret={caretMenu ?? null}
          onShown={setHashShown}
          kind="hashtag"
          left={(box) => hashtagMenuLeft(textarea, hashMenu.start, box.left, box.width)}
        >
          {(boundary, maxListHeight) => (
            <SkillReferenceMenu
              id={hashListboxId}
              items={hashMenu.items}
              activeIndex={hashMenu.activeIndex}
              onSelect={hash.select}
              boundary={boundary}
              prefer={caretMenu?.prefer ?? 'above'}
              maxListHeight={maxListHeight}
            />
          )}
        </FloatingSkillMenu>
      ) : null}
      {threadMenu && pickerPart && textarea && wrap && host ? (
        <FloatingSkillMenu textarea={textarea} wrap={wrap} host={host} caret={caretMenu ?? null} onShown={setThreadShown}>
          {(boundary, maxListHeight) => <pickerPart.Menu id={threadListboxId} picker={threadPicker} boundary={boundary} prefer={caretMenu?.prefer ?? 'above'} maxListHeight={maxListHeight} />}
        </FloatingSkillMenu>
      ) : null}
      {tagMenu && options && tagsPart && textarea && wrap && host ? (
        <FloatingSkillMenu textarea={textarea} wrap={wrap} host={host} caret={caretMenu ?? null} onShown={setTagShown}>
          {(boundary) => <tagsPart.Picker id={tagListboxId} menu={tagMenu} options={options} onSelect={select} field={textarea} boundary={boundary} />}
        </FloatingSkillMenu>
      ) : null}
      {lead ? <FieldLead value={value}>{lead}</FieldLead> : null}
      <ComposerTokenTextarea
        textareaRef={attach}
        value={value}
        onChange={(event) => {
          // The browser's undo and redo bring back the thread mentions the words had (threadMentions.ts).
          const kind = (event.nativeEvent as InputEvent).inputType;
          setText(event.target.value, event.target.selectionEnd, kind === 'historyUndo' || kind === 'historyRedo');
          skills.onEdit(kind);
          mention.onEdit(kind);
          hash.onSelect();
          threadPicker.onSelect();
        }}
        onKeyDown={(event) => {
          if (holdsImeEscape(event)) return;
          if (tagMenu && tagShown && (event.key === 'Enter' || event.key === 'Tab') && !isImeCompositionKey(event) && !event.metaKey && !event.ctrlKey && !event.altKey && tagMenu.activeIndex !== null) {
            event.preventDefault();
            select(tagMenu.activeIndex);
            return;
          }
          if (tagMenuShown && mention.onKeyDown(event)) return;
          if (hashMenuShown && hash.onKeyDown(event)) return;
          if (threadMenuShown && threadPicker.onKeyDown(event)) return;
          if (skillMenuShown && skills.onKeyDown(event)) return;
          if (threadMentions.onKeyDown(event)) return;
          onKeyDown?.(event);
        }}
        onSelectCaret={() => {
          threadMentions.onSelect();
          skills.onSelect();
          mention.onSelect();
          hash.onSelect();
          threadPicker.onSelect();
        }}
        placeholder={voiceLive ? '' : placeholder}
        mirrorPaint={voice && voiceParts ? voiceParts.paint(voice, value) : undefined}
        sizeClassName=""
        textClassName=""
        inputClassName="ib-rtext"
        mirrorClassName="ib-rmirror"
        skillReferences
        tokens={fieldTokens}
        mentionChips={source ? { people: mention.mentions, tokenClassName: TAG_TOKEN_CLASS, fullNames: tagsFullNames } : null}
        listboxId={listboxId}
        listboxOpen={skillMenuShown || hashMenuShown || threadMenuShown || tagMenuShown}
        activeOptionId={activeOption}
        inputProps={{ 'aria-label': ariaLabel, 'aria-describedby': describedBy, rows, onFocus }}
      />
      {threadMentions.overlay}
      {voice && voiceParts && <voiceParts.Note voice={voice} glide={voiceNoteGlide} />}
      <HumanOnlySkillNotice skills={skills.humanOnlyReferences} destination={destination} />
      {options && tagsPart && showNotes && (tags?.note ? tags.note({ id: notesId, tagged, focusField: () => innerRef.current?.focus() }) : <tagsPart.Notes id={notesId} tagged={tagged} owner={owner} />)}
      {options && (
        <div className="ib-sr" role="status" aria-live="polite" data-tag-live="">
          {tagMenu ? `${tagsCount(tagMenu.items.length)}${announce ? `. ${announce}` : ''}` : announce}
        </div>
      )}
    </div>
  );
}

/**
 * Where the list is drawn: an open modal dialog (compose) when the field is in
 * one, since a dialog is in the top layer and anything outside it renders
 * under it; else the Inbox's root, which carries the theme's colours. Never
 * inside the field's own boxes: the reply foot scrolls in its own box on an
 * iPhone with the keyboard up, and its `z-index` traps anything inside it
 * under the thread's header, so a list drawn there was cut at the foot's top
 * edge (only the last row's bottom showed) and hidden behind the header.
 */
export function skillMenuHost(field: HTMLElement): HTMLElement {
  // An Inbox floating draft's field on a phone: its own layer, which the phone raises over the page while the draft is
  // open (floaters.css `.ib-rf-over`, z 85), so a list drawn at the root (z 60) would open behind it. A computer's
  // draft keeps its list at the root, as before.
  return field.closest<HTMLElement>('dialog[open]') ?? field.closest<HTMLElement>('.ib-rf-layer.ib-rf-over') ?? field.closest<HTMLElement>('.pn-inbox') ?? field.ownerDocument.body;
}

/** The space the list keeps from the field above it (inbox.css once set it with a margin: 8 px, 10 on a phone); the menu's own gap is 6. */
const FIELD_GAP_EXTRA = 2;
const PHONE_FIELD_GAP_EXTRA = 4;
/** What the menu spends around its list on one side: its 6 px gap, 8 px from the room's edge, its border. */
const SIDE_CHROME = 16;
/** The least list ever shown: one whole row and the list's padding (a 44 px phone row, until a row is measured). */
const MIN_LIST_ROOM = 56;
/** The list's own padding above and below its rows (SkillReferenceMenu's `p-1.5`). */
const LIST_PADDING = 12;
/** A list widened past its field (`minWidth`) keeps this far from the visible area's sides (the menu's own 8 px). */
const WIDE_LIST_MARGIN = 8;

interface MenuFrame {
  box: AnchorBox;
  room: VerticalBox | null;
  cap: number | undefined;
  /** One whole row and the list's padding: the list is never shorter (a sliver of a row is never shown). */
  least: number;
  /** fieldInSight: the field has focus and nothing covers it. */
  shown: boolean;
  /**
   * The box's top in the window. A host that moves with the field (the reaction tray's layer, which follows its
   * anchor a frame after a scroll) leaves `box` unchanged, so without it the list kept the side it measured before.
   */
  at: number;
}

// Object.is: a reading that is NaN (a viewport mid-rotation) still equals itself, so the commit loop converges.
const sameFrame = (a: MenuFrame, b: MenuFrame) =>
  a.shown === b.shown &&
  Object.is(a.at, b.at) &&
  a.least === b.least &&
  Object.is(a.box.top, b.box.top) &&
  Object.is(a.box.bottom, b.box.bottom) &&
  Object.is(a.box.left, b.box.left) &&
  Object.is(a.box.width, b.box.width) &&
  Object.is(a.cap, b.cap) &&
  Object.is(a.room?.top, b.room?.top) &&
  Object.is(a.room?.bottom, b.room?.bottom);

/**
 * The list, portaled to `host` (skillMenuHost) and laid over a box: the
 * field's box (the reply box, New message, full screen's card, a page
 * comment), or with `caret` the caret's line (compose's tall field).
 * SkillReferenceMenu hangs the list above or below that box by the room it
 * really has (read at every measure: the visual viewport under the thread's
 * header, skillListRoom; compose's own bounds with `caret`) and caps the list
 * to it, so all of the list is on screen and scrolls in what is left. The box
 * and the room follow the field on every render and on anything that moves
 * them: a scroll anywhere, a resize, the visual viewport (the keyboard opening
 * or closing), a change of the field's size, and the root's keyboard state
 * (phone.ts pins the page a frame after the keyboard opens).
 *
 * It is drawn only while the field has focus and is in sight (fieldInSight):
 * at the root it is above the whole shell, so anything that covers the field
 * (full view, a tucked card, a sheet, an action note that hides the reply foot
 * on a phone) would otherwise leave it floating, and pressable, over that.
 * Focus moves, the shell's own changes and the end of a transition re-check.
 * `onShown` tells the field, which then leaves the list's keys alone.
 *
 * Also a one-line field's list (`textarea` an input: a saved emoji's name field in the reaction tray, SkillNameInput),
 * with `minWidth` so its rows read as the reply box's do beside a narrow field.
 */
export function FloatingSkillMenu({
  textarea,
  wrap,
  host,
  caret,
  onShown,
  children,
  kind = 'skill',
  left,
  minWidth,
  roomOf,
}: {
  textarea: HTMLTextAreaElement | HTMLInputElement;
  wrap: HTMLElement;
  host: HTMLElement;
  caret: CaretMenuOptions | null;
  /** `hashtag`: the initiatives (inbox.css draws `#` in place of the skill icon, without the source column). */
  kind?: 'skill' | 'hashtag';
  /** The list's left edge inside the anchor, from the anchor's box in viewport x (the `#` list: under the `#`). */
  left?: (box: { left: number; width: number }) => number;
  /** The list is at least this wide (px), from the left edge of the box it hangs off, kept inside what is visible. */
  minWidth?: number;
  /** The field is drawn outside its pane (the reaction tray's, at the root): the room is this element's pane's, under its header. */
  roomOf?: Element | null;
  onShown: (shown: boolean) => void;
  children: (boundary: () => VerticalBox | null, maxListHeight: number | undefined) => React.ReactNode;
}) {
  const [frame, setFrame] = useState<MenuFrame | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const caretRef = useRef(caret);
  caretRef.current = caret;
  // Set by update() when not even the caret's line leaves one whole row under the thread's header: the room is then
  // all that is visible, the header included, since a whole row over the header beats a sliver of one.
  const overHeaderRef = useRef(false);
  const room = useCallback((): VerticalBox | null => {
    const own = caretRef.current;
    if (own) return own.bounds();
    return overHeaderRef.current ? seenBox(textarea.ownerDocument.defaultView ?? window) : skillListRoom(roomOf ?? textarea);
  }, [textarea, roomOf]);

  const update = useCallback(() => {
    const own = caretRef.current;
    const phone = isPhone();
    const atCaret = (): AnchorBox => {
      const field = textarea.getBoundingClientRect();
      // Not laid out (a test DOM): the field's top edge, so the menu still renders. A one-line input is its own line.
      const line = (textarea instanceof HTMLTextAreaElement ? caretLineRect(textarea) : { top: field.top, bottom: field.bottom }) ?? { top: field.top, bottom: field.top };
      return caretAnchor(line, visibleBox(textarea, host), { left: field.left, width: field.width });
    };
    let anchor = own ? atCaret() : fieldAnchor(wrap, host, phone ? PHONE_FIELD_GAP_EXTRA : FIELD_GAP_EXTRA, phone ? 1 : 0);
    // One whole row, as drawn (a phone's row is two lines), and the list's padding.
    const row = anchorRef.current?.querySelector<HTMLElement>('[data-skill-item]')?.getBoundingClientRect().height ?? 0;
    const least = row > 0 ? row + LIST_PADDING : MIN_LIST_ROOM;
    const fits = (a: AnchorBox, r: VerticalBox) => Math.max(a.top - r.top, r.bottom - a.bottom) - SIDE_CHROME >= least;
    const side = (a: AnchorBox, r: VerticalBox) => Math.max(a.top - r.top, r.bottom - a.bottom);
    overHeaderRef.current = false;
    let r = room();
    let tight = false;
    // Too little room on both sides of the box for one whole row (a phone on its side with the keyboard up: ~110 to
    // 140 px visible): hang the list off the caret's line instead, over the rest of the box. Still too little under
    // the thread's header: the room is all that is visible, over the header, and the list is one row that scrolls.
    // Too little even then: the list's edge moves onto the caret's line just far enough for that one row.
    if (!own && r && !fits(anchor, r)) {
      const line = atCaret();
      if (side(line, r) > side(anchor, r)) anchor = line;
      if (!fits(anchor, r)) {
        const all = seenBox(textarea.ownerDocument.defaultView ?? window);
        overHeaderRef.current = true;
        tight = true;
        r = all;
        anchor = side(line, all) >= side(anchor, all) ? line : anchor;
        if (!fits(anchor, all)) {
          const need = least + SIDE_CHROME;
          const edge = anchor.top - all.top >= all.bottom - anchor.bottom ? all.top + need : all.bottom - need;
          anchor = { ...anchor, top: edge, bottom: edge };
        }
      }
    }
    // A file's comment row (an image's, a film's): the list spans the whole card, not the one-line field squeezed
    // between the row's time chip, frame and buttons, so names and descriptions read as in the reply box.
    const card = own ? null : wrap.closest('.ib-crowfield')?.closest<HTMLElement>('.ib-ccard');
    if (card) {
      const c = card.getBoundingClientRect();
      if (c.width > anchor.width) anchor = { ...anchor, left: c.left, width: c.width };
    }
    if (minWidth && anchor.width < minWidth) {
      const view = textarea.ownerDocument.defaultView ?? window;
      const seenWidth = view.visualViewport?.width || view.innerWidth;
      // A pinch-zoomed page: the visible area starts at the visual viewport's left, not at 0.
      const seenLeft = Number.isFinite(view.visualViewport?.offsetLeft) ? view.visualViewport!.offsetLeft : 0;
      const width = Math.max(anchor.width, Math.min(minWidth, seenWidth - 2 * WIDE_LIST_MARGIN));
      const leftEdge = Math.max(seenLeft + WIDE_LIST_MARGIN, Math.min(anchor.left, seenLeft + seenWidth - WIDE_LIST_MARGIN - width));
      anchor = { ...anchor, left: leftEdge, width };
    }
    // In the host's coordinates: an absolute box is placed against its padding box.
    const h = host.getBoundingClientRect();
    const box: AnchorBox = {
      top: Math.round(anchor.top - h.top - host.clientTop + host.scrollTop),
      bottom: Math.round(anchor.bottom - h.top - host.clientTop + host.scrollTop),
      left: Math.round(anchor.left - h.left - host.clientLeft + host.scrollLeft),
      width: Math.round(anchor.width),
    };
    const seen = seenBox(textarea.ownerDocument.defaultView ?? window);
    const phoneCap = phone ? phoneSkillListHeight(seen.bottom - seen.top) : undefined;
    const cap = own ? own.maxListHeight : tight ? least : Number.isFinite(phoneCap) ? phoneCap : undefined;
    const shown = fieldInSight(textarea, textarea.closest('.ib-pfoot, dialog') ?? wrap, host, anchorRef.current);
    const next: MenuFrame = { box, room: r, cap, least, shown, at: Math.round(anchor.top) };
    setFrame((prev) => (prev && sameFrame(prev, next) ? prev : next));
  }, [host, textarea, wrap, room, minWidth]);

  // Every commit: the caret moved or the text changed (the equality guard above converges).
  useLayoutEffect(() => {
    update();
  });

  useEffect(() => {
    const view = textarea.ownerDocument.defaultView ?? window;
    const viewport = view.visualViewport;
    let raf = 0;
    // Now, and again once the page has laid itself out for the change (phone.ts applies the keyboard a frame later).
    const soon = () => {
      update();
      view.cancelAnimationFrame(raf);
      raf = view.requestAnimationFrame(() => {
        update();
        raf = view.requestAnimationFrame(update);
      });
    };
    view.addEventListener('scroll', soon, true);
    view.addEventListener('resize', soon);
    viewport?.addEventListener('resize', soon);
    viewport?.addEventListener('scroll', soon);
    const watch = typeof MutationObserver === 'function' ? new MutationObserver(soon) : null;
    watch?.observe(textarea.ownerDocument.documentElement, { attributes: true, attributeFilter: ['style', 'data-ib-keyboard', 'data-ib-keyboard-pin'] });
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null;
    sized?.observe(wrap);
    // What can cover the field or take its focus: focus moving, the shell drawing something new (full view, a sheet,
    // a card tucked with `inert`), and a slide-in finishing.
    const doc = textarea.ownerDocument;
    doc.addEventListener('focusin', soon);
    doc.addEventListener('focusout', soon);
    doc.addEventListener('transitionend', soon, true);
    doc.addEventListener('animationend', soon, true);
    const shell = typeof MutationObserver === 'function' ? new MutationObserver(soon) : null;
    shell?.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert', 'hidden', 'class', 'open'] });
    return () => {
      doc.removeEventListener('focusin', soon);
      doc.removeEventListener('focusout', soon);
      doc.removeEventListener('transitionend', soon, true);
      doc.removeEventListener('animationend', soon, true);
      shell?.disconnect();
      view.cancelAnimationFrame(raf);
      view.removeEventListener('scroll', soon, true);
      view.removeEventListener('resize', soon);
      viewport?.removeEventListener('resize', soon);
      viewport?.removeEventListener('scroll', soon);
      watch?.disconnect();
      sized?.disconnect();
    };
  }, [update, textarea, wrap]);

  const shown = frame?.shown ?? false;
  useEffect(() => {
    onShown(shown);
  }, [onShown, shown]);
  useEffect(() => () => onShown(false), [onShown]);

  if (!frame || !frame.shown) return null;
  const { box } = frame;
  return createPortal(
    <div
      ref={anchorRef}
      // A press on the list's own chrome (its padding, its scrollbar) keeps the caret in the field; rows insert on pointerdown.
      onMouseDown={(event) => event.preventDefault()}
      className="ib-skanchor"
      data-skill-menu-anchor={caret ? 'caret' : 'field'}
      data-hashtag-menu={kind === 'hashtag' ? '' : undefined}
      style={
        {
          top: box.top,
          left: box.left,
          width: box.width,
          height: Math.max(0, box.bottom - box.top),
          '--ib-skill-list-least': `${frame.least}px`,
          ...(left ? { '--ib-hash-x': `${left({ left: box.left + host.getBoundingClientRect().left + host.clientLeft - host.scrollLeft, width: box.width })}px` } : {}),
        } as React.CSSProperties
      }
    >
      {children(room, frame.cap)}
    </div>,
    host,
  );
}
