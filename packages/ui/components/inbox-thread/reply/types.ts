/**
 * The reply box's contract in ui: the data it shows, the parts a host hands in, and the engines behind its drafts and
 * files. The data types are the Inbox's own as they are today (each names its source), so the Inbox's values fit
 * unchanged and its old paths can re-export these. Two seams take a stage 1 change on the Inbox's side: voice (its
 * parts gain `attach`, and `paint` and `hidesCaret` take the handle) and drafts (the Inbox wraps `createThreadMentions`
 * and `createReplyDraftPage` in one `create`). Nothing here draws or runs.
 *
 * Parts and engines are optional. Absent means not drawn and its code not loaded. Most part members are methods, so a
 * host's own richer types fit. TypeScript then does not check what a part is handed, so four pairs carry a rule
 * instead: the comments and Summary, the voice handle and voice parts, the drafts engine's scope and the field's
 * thread mentions, and the tag options and the tags part. The box hands a part only what the same host gave it; a host
 * never mixes its parts with another engine's or host's values. The mentions pair is also checked: `Scope` ties them.
 * Keep a parts or engines object's identity stable for the box's life: a hook part is called on every render.
 */
import type { ClipboardEvent, ComponentType, DragEvent, KeyboardEvent, ReactNode, RefObject } from 'react';
import type { DraftFileUploader, ReplyDraftFileRef, ReplyDraftStore } from '@plannotator/core/inbox-reply-draft';
import type { InboxActionOutcome, InboxAuthor, InboxDraftFile, InboxMessageWire, InboxReplyDraft, InboxReplyMention, InboxReplyQuote, InboxUpload } from '@plannotator/core/inbox-types';
import type { ComposerMirrorPaint } from '../../ComposerTokenTextarea';
import type { MentionMenuState } from '../../../hooks/useMentionAutocomplete';
import type { MentionPerson } from '../../../utils/mentions';
import type { SkillCatalogEntry, SkillReferenceToken } from '../../../utils/skillReferences';

// ── What the box shows ────────────────────────────────────────────────────────────────────────────────────────────

/** A file in the box: picked, dropped or pasted, uploading, in, or refused on its tile (Inbox `compose/ComposeFiles.tsx`). */
export interface ComposeFile {
  /** Stable for React; the upload's id once it is in. */
  key: string;
  name: string;
  size: number;
  state: 'uploading' | 'done' | 'refused';
  progress: number;
  upload: InboxUpload | null;
  error: string | null;
  /** A local preview of an image picked here; a reopened draft's only from its uploader's `previewUrl`. */
  preview: string | null;
  /** A long paste attached as a file: the words it holds, so Put back can return them. */
  pasted?: PastedText | null;
  /** A file already uploaded, added by reference: its bytes' hash from the first moment. */
  reuse?: { sha256: string } | null;
  /** Just pointed at (added again): the tile says so for a moment. */
  flash?: boolean;
  /** A file its draft did not take: its upload's id, refused on its tile until removed. */
  gone?: string;
}

/** A long paste the person can put back in the box (Inbox `compose/ComposeFiles.tsx`). */
export interface PastedText {
  /** The exact text pasted; null for a tile a draft brought back (read from its upload on Put back). */
  text: string | null;
  /** The tile's name line: the first words. */
  preview: string;
  /** When it was pasted (ms): the tile reads "Undo" for a moment. */
  at: number;
}

/** Both windows hold words for this reply: the line, Keep mine and Discard mine (Inbox `components/DraftLabel.tsx`). */
export interface DraftConflict {
  /** The line's id: the box names it in aria-describedby. */
  id: string;
  text: string;
  onKeepMine: () => void;
  onDiscard: () => void;
}

/** Where a jump lands: a question's card, an action item's row, or a message (Inbox `components/ReplacedQuestion.tsx`). */
export type JumpTarget = { kind: 'question' | 'action'; messageId: string; key: string } | { kind: 'message'; messageId: string };

/** One answer the reply carries: a pick saved on a card (Inbox `components/ReplyAnswers.tsx`). */
export interface DraftAnswer {
  /** `<message id>/<key>`. */
  id: string;
  messageId: string;
  key: string;
  /** The question's number in its message (Q1, Q2…). */
  number: number;
  prompt: string;
  /** The answer's words: the pick, Other, the text, a note. */
  answer: string;
  /** The asking message as a group heading shows it ("Claude Code's message, 2:58 PM"). */
  messageName: string;
  /** The attached file the question was asked in; absent for the message's body. */
  fileId?: string;
}

/** One action item the reply carries, with the person's mark (Inbox `components/ReplyAnswers.tsx`). */
export interface ActionRow {
  id: string;
  messageId: string;
  number: number;
  prompt: string;
  outcome: InboxActionOutcome;
  note: string | null;
  /** The agent saw it done itself; the person's note is what goes. */
  seen?: boolean;
}

/** A take back's state: its refusal line, or the note over the box (Inbox `takeBack.ts`). */
export interface TakeBackState {
  id: string;
  busy: boolean;
  line: string | null;
  note: string | null;
}

/** The open questions a Send skips or keeps open (Inbox `components/ReplySummary.tsx` `FootSkip`). */
export interface FootSkip {
  /** The unanswered questions (kept open) or the ones this Send skips. 0: none unanswered. */
  count: number;
  keepOpen: boolean;
  onToggle: () => void;
}

/**
 * The comments the reply takes, for the Summary part (the Inbox's `FootComments`). The box reads only `list.card`:
 * a list the full-screen card draws is not open in the box. The rest is the part's. Pairing rule: the box hands the
 * Summary part only the `comments` the same host passed; a host never gives another host's comments to its Summary.
 */
export interface ReplyBoxComments {
  list: { card?: boolean } | null;
}

// ── Who gets the reply ────────────────────────────────────────────────────────────────────────────────────────────

/** `ended`: its session is gone; `reader`: reads the Inbox, not woken; `old`: a live session on an older Plannotator. */
export type RecipientState = 'live' | 'ended' | 'reader' | 'old';

/** One row of the recipient list (Inbox `replyRecipients.ts`). */
export interface RecipientRow {
  session: string;
  host: string | null;
  /** The name in the chip and the list: "Claude Code (plannotator)", "Claude Code 2", or the name the person gave it. */
  label: string;
  /** What a phone's pill shows: the folder alone when the label carries one, else the label. */
  short: string;
  /** The name it would have if no session were renamed: what tells two rows apart when names collide. Absent: the label. */
  fallback?: string;
  state: RecipientState;
  /** It can take the reply alone (be the first recipient). Absent: it can. */
  alone?: boolean;
  /** A start row: a new session of this agent, in `project`; `asleep`, its computer is away. */
  start?: { project: string; asleep: boolean };
  /** Its row offers Remove: one of the thread's agents, not the last one there. */
  removable?: boolean;
  /**
   * A running session not in the thread yet, under "Add an agent": picked, it rides this reply as an added agent (the
   * `@` tag's "Add instead"), beside whoever the reply goes to. Never the first recipient.
   */
  adds?: boolean;
}

/** Each session's title, where it has one, by session id (Inbox `sessionLabels.ts`). */
export type SessionLabels = Readonly<Record<string, string>>;

/** The recipient control from plain data (Inbox `components/reply/replyBoxSeams.ts`). Absent from the box: no control. */
export interface ReplyBoxRecipients {
  /** Every agent the list offers, live first, ended last. */
  rows: readonly RecipientRow[];
  /** Who gets the reply now, the one it answers first. */
  chosen: readonly RecipientRow[];
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Who gets the reply from now on (ids, the one it answers first). */
  onChange: (to: readonly string[]) => void;
  /** The most agents one reply goes to. 1: the list picks one, with no ticks. Unset: no limit, as in the Inbox. */
  maxRecipients?: number;
  /** Who gets it once `row` is ticked in or out. Absent: `row` in or out of `chosen`. */
  toggle?: (row: RecipientRow) => readonly string[];
  /** The list's last row, "Tag another agent". Absent: none. */
  onTagAnother?: () => void;
  /** Remove a row's agent from the thread (a row with `removable`). Absent: no Remove. */
  onRemove?: (row: RecipientRow) => void;
  /** Rename… in each agent row's ⋯ menu (`RecipientRename`). Absent: no ⋯ and no menu: the list as it was. */
  rename?: RecipientRename;
  labels?: SessionLabels;
  /** The folder a session works in. */
  folderOf?: (session: string) => string;
  /** A phone: the pane its sheet is drawn in. */
  section?: HTMLElement | null;
  /** The list picks several by tapping rows (`RecipientPicks`), with more than one to pick (`maxRecipients` over 1). Absent: the list as it was. */
  many?: RecipientPicks;
  /** "Hand off" on a live row: the thread goes to that agent with the next Send. Absent: no hand-off from the list. */
  handOff?: RecipientHandOff;
}

/** Handing the whole thread to one live agent from the "to" list: the next Send hands it over, with words or none. */
export interface RecipientHandOff {
  /** Whether the row offers "Hand off" (a live, woken agent that does not own the thread, here or on a linked computer). */
  can: (row: RecipientRow) => boolean;
  /** "Hand off" pressed on a row. */
  on: (row: RecipientRow) => void;
  /** The session the next Send hands the thread to, or null. The chip then leads with "hand off to". */
  to: string | null;
}

/**
 * A list where a tap on a row ticks it in or out and the list stays open, the host's rules deciding what a tap does
 * (the Inbox: a swarm thread). Only a row that `ticks` is a checkbox, its circle only showing the row's tick; any other
 * row keeps its own tap (that agent alone). `head` is the host's own row over the others (the Inbox: "Select all").
 */
export interface RecipientPicks {
  /** Whether the row is a checkbox. False: the row as it was. */
  ticks: (row: RecipientRow) => boolean;
  /** Whether a tap on a row that `ticks` does anything (false: the row is disabled). */
  can: (row: RecipientRow) => boolean;
  /** A tap on a row that `ticks`: tick or untick it. */
  onRow: (row: RecipientRow) => void;
  /** Drawn at the list's top, before its rows; `phone`: in a phone's sheet. Absent: nothing over the rows. */
  head?: (phone: boolean) => ReactNode;
}

/**
 * Rename an agent where the person sees it: a row's ⋯ menu in "Who gets this reply" offers Rename…, and the row's name
 * becomes the host's own field in its place (the Inbox: the sidebar's agent name field, so the two renames are one).
 * Every agent row the host `offers` gets the ⋯ (never a start row). The box draws the ⋯, the menu and the row around
 * the field; the field, its save and its words are the host's.
 */
export interface RecipientRename {
  /** The field, drawn in the row's name's place. Called on each render: return an element of a stable component. */
  field: (props: RecipientRenameFieldProps) => ReactNode;
  /** Whether a row can be renamed here (false: no ⋯ on it). Absent: every agent row can. */
  offers?: (row: RecipientRow) => boolean;
}

export interface RecipientRenameFieldProps {
  row: RecipientRow;
  /** The row's own name as it shows it (its title, else its label), without the fallback name a shared title adds. */
  name: string;
  /** Close the field, after a save or a cancel. `refocus`: focus goes back to the row's ⋯ (Enter, Escape). */
  done: (refocus: boolean) => void;
}

/** The recipient control's props, as the phone and computer controls take them (Inbox `components/PhoneReplyRecipient.tsx`). */
export interface RecipientControlProps {
  rows: readonly RecipientRow[];
  chosen: readonly RecipientRow[];
  open: boolean;
  onOpen: (open: boolean) => void;
  onOnly: (row: RecipientRow) => void;
  /** Add a second recipient. Absent: one recipient only. */
  onToggle?: (row: RecipientRow) => void;
  onTagAnother?: () => void;
  onRemove?: (row: RecipientRow) => void;
  /** Rename… in each agent row's ⋯ menu. Absent: no ⋯. */
  rename?: RecipientRename;
  /** The thread's pane: a phone's sheet is drawn in it. */
  section: HTMLElement | null;
  labels: SessionLabels;
  folderOf: (session: string) => string;
  /** What is sent: a reply, or a new thread's first message. */
  noun?: 'reply' | 'message';
  max?: number;
  /** Rows ticked in and out with the list open (`RecipientPicks`). Absent: the list as it was. */
  many?: RecipientPicks;
  /** "Hand off" on a live row: the thread goes to that agent with the next Send. Absent: no hand-off from the list. */
  handOff?: RecipientHandOff;
}

// ── Skills, voice, mentions ───────────────────────────────────────────────────────────────────────────────────────

/** A command of the host's own in the `/` list: a window action, not a skill (Inbox `components/ComposerFieldBase.tsx`). */
export interface ComposerCommand {
  /** The name typed after `/`. */
  name: string;
  description: string;
  /** Gets the words left once the typed `/…` is taken out. */
  run: (words: string) => void;
}

/** The Skills button and the list a `/` opens (Inbox `components/reply/replyBoxSeams.ts`). Absent: neither. */
export interface ReplyBoxSkills {
  /** The button: open the list at the caret. */
  onOpen: () => void;
  /** "No skills are installed" shows in the row. */
  noneHint: boolean;
  /** Which skills the list offers and paints. Keep its identity stable. */
  filter?: (entry: SkillCatalogEntry) => boolean;
  /** The host's own commands, listed with the skills. Keep its identity stable. */
  commands?: readonly ComposerCommand[];
}

/** A voice session as the field and the voice parts get it: `session` keys the attach; the rest is the voice code's. */
export interface FieldVoiceHandle {
  readonly session: object;
  /** Send waits: the reply could otherwise go without the words. */
  readonly busy: boolean;
}

/** A voice session as the box reads it; `others.busy`: another take Send waits for. */
export interface ReplyVoiceHandle extends FieldVoiceHandle {
  readonly others: { readonly busy: boolean };
}

/**
 * Voice in the field: it attaches itself, paints, hides the caret and draws its note. ui never names the voice code.
 * Pairing rule: each member is handed only the handle that came with these parts (`ReplyBoxVoice`), never another's.
 */
export interface FieldVoiceParts {
  /**
   * Puts the session on the field; returns the detach. The field calls it from a passive `useEffect` keyed on
   * `voice.session` (never `useLayoutEffect`), as the Inbox's field does today: the voice code stops a take in a layout
   * cleanup, which must run before this detach, or a take still recording is dropped.
   */
  attach(voice: FieldVoiceHandle, field: HTMLTextAreaElement): () => void;
  /** A take is live: the field hides its caret and placeholder. */
  hidesCaret(voice: FieldVoiceHandle): boolean;
  paint(voice: FieldVoiceHandle, value: string): ComposerMirrorPaint | undefined;
  Note(props: { voice: FieldVoiceHandle; glide?: boolean }): ReactNode;
}

/** The voice entry's parts: the row's microphone and status line, and the field's. */
export interface ReplyVoiceParts extends FieldVoiceParts {
  MicButton(props: { voice: FieldVoiceHandle; phone: boolean; separateFinish?: boolean }): ReactNode;
  StatusLine(props: { voice: FieldVoiceHandle; phone: boolean }): ReactNode;
}

/**
 * The reply's voice (Inbox `components/reply/replyBoxSeams.ts`). Absent: no microphone, no voice line, no voice code.
 * Pairing rule: `handle` and `parts` come from one voice entry; the box hands `parts` only this `handle`.
 */
export interface ReplyBoxVoice {
  handle: ReplyVoiceHandle;
  parts: ReplyVoiceParts;
}

/** A thread as a mention names it (Inbox `threadMentions.ts`). */
export interface MentionRef {
  id: string;
  title: string;
  project?: string | null;
  archived?: boolean;
  /** The linked computer whose Inbox holds the thread. Absent: this window's own. */
  machine?: string | null;
}

/** A host's way to name a thread as a mention: from what it holds, or by asking. Null: no thread. */
export interface MentionRefs {
  known(id: string): MentionRef | null;
  resolve(id: string): Promise<MentionRef | null>;
}

/**
 * Where a box's thread mentions are kept: what the controller reads at a Send. The host's own scope has more (the
 * Inbox's `ThreadMentions`); ui's `NO_DRAFTS` gives only this.
 */
export interface ReplyMentionsScope {
  mentionsFor(threadId: string, text: string): readonly InboxReplyMention[];
}

/**
 * What the field hands its thread-mentions part (Inbox `replyMentions.tsx` `ReplyMentionsHost`). `Scope` is the
 * drafts engine's: pairing rule, the part is handed only the scope the same host's engine made.
 */
export interface FieldMentionsHost<Scope extends ReplyMentionsScope = ReplyMentionsScope> {
  /** The thread the reply answers, or with `reader` the draft's own id. */
  threadId: string;
  text: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  wrapRef: RefObject<HTMLDivElement | null>;
  /** A dictation take is live: what goes in lands at the end of the words. */
  voiceLive: boolean;
  /** A field that takes no mentions: nothing runs. */
  off?: boolean;
  /**
   * Which mentions a field with a thread takes (the field's `mentionReach`). `all` (absent): the thread's own reply box,
   * where mentions from outside the words land too (the Inbox's row menu, a dropped row). `typed`: only those typed
   * or pasted into the words (the Inbox's floating drafts).
   */
  reach?: 'all' | 'typed';
  /** The box's scope, from the drafts engine's `create`. Absent: the part's own default. */
  scope?: Scope;
  /** The field's `mentionReader`: the words answer no thread, and go to this agent. */
  reader?: FieldMentionReader;
}

/** Who reads words that answer no thread yet (the Inbox's New message): the agent they go to. */
export interface FieldMentionReader {
  /** The linked machine it works on; null: this window's own. */
  machine: string | null;
  /** The project it works in: "this project" in a thread list, and the one a mention's label leaves out. Null: not known. */
  project: { id: string | null; name: string | null } | null;
}

/** What the thread-mentions part gives the field (Inbox `replyMentions.tsx` `useReplyMentions`). */
export interface FieldThreadMentions {
  tokens: readonly SkillReferenceToken[];
  /** The words changed (`caret` after it, when known; `undo`: the browser's undo or redo). */
  commit: (next: string, caret?: number | null, undo?: boolean) => void;
  onSelect: () => void;
  /** True: the key was taken (a mention removed whole). */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onPaste: (event: ClipboardEvent<HTMLElement>) => void;
  overlay: ReactNode;
  describedBy: string | undefined;
}

/**
 * One row of the `@` picker (Inbox `tags.ts`). The field reads `id`, `owner` and `taggable`; the rest is the tags
 * part's. A host without the Inbox's ideas passes `wakes: true` and `taggable: true` (absent would read as an older
 * Plannotator, so they stay required), its own `agent`, `detail` and `group` words, and `project: null`.
 */
export interface TagOption {
  /** The session id: the mention id and the tag's `session`. */
  id: string;
  host: string | null;
  /** Its readable label: the `@<label>` token and the chip. */
  label: string;
  /** The name the person gave it: what the picker row leads with. Never in the token. */
  name?: string;
  /** The label with its session's whole title, for the row's hover. Null when untitled. */
  full?: string | null;
  /** The agent's own name ("Claude Code", "Pi"). */
  agent: string;
  /** The picker row's second line. */
  detail: string;
  /** The group heading. */
  group: string;
  owner: boolean;
  /** Its connection wakes it; false: it sees the reply when it next reads. */
  wakes: boolean;
  /** False: a live session on an older Plannotator. */
  taggable: boolean;
  project: string | null;
  /** A session on another linked computer: that computer's Inbox id, sent with the tag. */
  machine?: string;
}

/**
 * `@` tags in the field (Inbox `components/ComposerFieldBase.tsx` `InboxComposerTags`). Pairing rule: the field hands
 * the tags part (`FieldParts.tags`) only these `options`, from the same host; never another host's options.
 */
export interface FieldTags {
  options: readonly TagOption[];
  /** The sessions the text still tags, in order, every time they change. */
  onChange: (ids: readonly string[]) => void;
  /** The sessions a kept draft's words tag: tagged again while their `@label` stands in the words. */
  restore?: readonly string[];
  /** The names agents of the thread have or had (`MentionSource.fullNames`). */
  fullNames?: ReadonlySet<string>;
  /** The one line under the field while the text tags an agent that does not own the thread. Absent: the Notes part. */
  note?: (props: { id: string; tagged: readonly TagOption[]; focusField: () => void }) => ReactNode;
}

/** The `@` picker's pieces (Inbox `tags.ts`, `components/TagPicker.tsx`). The field needs both this part and `tags`. */
export interface FieldTagsPart {
  people(options: readonly TagOption[]): MentionPerson[];
  /** The part's own search and order (`MentionSource.match`). With it the first row is active once a letter is typed. Absent: the names that hold what was typed. */
  match?(options: readonly TagOption[], query: string, tagged: ReadonlySet<string>): TagOption[];
  /** What the live region says when a row is picked. */
  pickedWords(option: TagOption): string;
  /** Said when a row on an older Plannotator is picked. */
  updateWords: string;
  Picker(props: {
    id: string;
    menu: MentionMenuState;
    options: readonly TagOption[];
    onSelect: (index: number) => void;
    field?: HTMLTextAreaElement | null;
    boundary?: () => { top: number; bottom: number } | null;
  }): ReactNode;
  Notes(props: { id?: string; tagged: readonly TagOption[]; owner: TagOption | null }): ReactNode;
}

/**
 * The field's Inbox-only pieces. Absent: `@` is plain text, no thread mentions, ui's own skill row icon. `Scope` is
 * the drafts engine's scope type: `useThreadMentions` is a function property, not a method, so where the two meet (one
 * `ReplyBoxProps<Scope>`) a part that needs a richer scope (the Inbox's) is refused beside a plainer one (`NO_DRAFTS`).
 */
export interface FieldParts<Scope extends ReplyMentionsScope = ReplyMentionsScope> {
  tags?: FieldTagsPart;
  /** A hook: called on every render of the field while the part is given. */
  useThreadMentions?: (host: FieldMentionsHost<Scope>) => FieldThreadMentions;
  /** The skill list row's icon (the Inbox's Plannotator mark on its built-ins). */
  skillRowIcon?(entry: SkillCatalogEntry): ReactNode;
  /** A thread picker on a typed trigger (the Inbox's `[[`, issue #4102). Absent: no such picker, the field as before. */
  threadPicker?: FieldThreadPickerPart;
}

/** What the field hands the thread-picker part: its words, its textarea, the thread it answers, its thread mentions. */
export interface FieldThreadPickerHost {
  text: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  /** The thread the reply answers (the field's `mentionThread`); absent: the part runs nothing. */
  replyThread: string | undefined;
  /** The field's thread-mentions part's answer: a pick goes in through it (the part's own, so it knows its shape). */
  threadMentions: FieldThreadMentions;
  /** Enter sends in this field (`enterPicks`): once a letter is typed, a row is active. */
  firstActive?: boolean;
  /** The field's `mentionReader`: `replyThread` is a draft's id then, and the project is this agent's. */
  reader?: FieldMentionReader;
}

/** The thread picker's state for the field: its list (null: closed) and the keys and caret reads it takes. */
export interface FieldThreadPicker {
  /** Open, with the row arrowed onto (`activeIndex`, its option id `<listbox id>-option-<index>`) or none. Null: closed. */
  menu: { activeIndex: number | null } | null;
  /** True: the key was the picker's (an arrow, Enter or Tab on a row, Escape). */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** The caret may have moved: read it. */
  onSelect: () => void;
}

/**
 * A thread picker (Inbox `useThreadPicker.ts` and `components/ThreadPickerMenu.tsx`). `use` is a hook, called on every
 * render while the part is given; `Menu` draws the list inside the field's floating box, the skill list's frame.
 */
export interface FieldThreadPickerPart {
  use: (host: FieldThreadPickerHost) => FieldThreadPicker;
  Menu: ComponentType<{ id: string; picker: FieldThreadPicker; boundary?: () => { top: number; bottom: number } | null; prefer?: 'above' | 'below'; maxListHeight?: number }>;
}

// ── The box's parts ───────────────────────────────────────────────────────────────────────────────────────────────

/** A host mark (Inbox `icons.tsx` `HostMark`: with `agent`, that agent's face). */
export interface HostMarkProps {
  host: string | null | undefined;
  big?: boolean;
  agent?: string | null;
  script?: boolean;
  /** False: what holds the mark already names its agent (the Inbox's mark then has no tooltip of its own). */
  tip?: boolean;
}

/**
 * What the box draws from the host. Each is absent unless given, and then not drawn, except the marks (absent: ui's
 * own, `inbox-thread/icons`). FileTiles is needed with a files engine. `Scope`: the drafts engine's (`FieldParts`).
 */
export interface ReplyBoxParts<Scope extends ReplyMentionsScope = ReplyMentionsScope> {
  field?: FieldParts<Scope>;
  FileTiles?(props: { files: readonly ComposeFile[]; onRemove: (key: string) => void; onPutBack?: (key: string) => void; onAttachFiles?: (files: FileList) => void }): ReactNode;
  /** The row's +: Attach a file, and Canvas when `onCanvas` is given. */
  PlusMenu?(props: { phone: boolean; iconSize: number; onFiles: (files: FileList) => void; onCanvas: (() => void) | null; onSkills?: () => void }): ReactNode;
  /** Around Send (a chat's own Send too): the host's Send later (its hold, its right-click, its picked time). Absent: Send alone. */
  SendWrap?(props: { send: ReactNode; phone: boolean }): ReactNode;
  /** `chat`, `compact`: a coordinator's box, where two or more rows stand behind one line that opens them. */
  Answers?(props: { answers: readonly DraftAnswer[]; onJump: (target: JumpTarget) => void; chat?: boolean }): ReactNode;
  Actions?(props: { actions: readonly ActionRow[]; onJump?: (target: JumpTarget) => void; compact?: boolean }): ReactNode;
  QuoteLine?(props: { message: InboxMessageWire; words?: string; phone: boolean; onRemove: () => void }): ReactNode;
  Summary?(props: { skip: FootSkip; dropped: number; comments: ReplyBoxComments | null }): ReactNode;
  DraftOffer?(props: { onRestore: () => void }): ReactNode;
  DraftHead?(props: { conflict: DraftConflict }): ReactNode;
  TakeBackNote?(props: { state: TakeBackState | null }): ReactNode;
  /** A phone's recipient control, in the row. */
  PhoneRecipient?(props: RecipientControlProps): ReactNode;
  HostMark?(props: HostMarkProps): ReactNode;
  AuthorMark?(props: { author: InboxAuthor | null | undefined; big?: boolean }): ReactNode;
}

/**
 * The face marks as a React context gives them, for what draws the recipient chip outside a reply box (the Inbox's
 * pulls `PullThreadStart` and `ShipMenu`). The value is the recipients move's (stage 1), in
 * `reply/recipients/hostMarks.tsx`: `HostMarkContext = createContext<HostMarkContextValue>({})`. The Inbox provides
 * its face-aware marks once around its window; a box's `parts.HostMark` / `parts.AuthorMark`, when given, win. Absent
 * both: ui's own marks (`inbox-thread/icons`).
 */
export type HostMarkContextValue = Pick<ReplyBoxParts, 'HostMark' | 'AuthorMark'>;

// ── Engines: drafts and files ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The files a reply draft keeps beside its words (Inbox `replyDraftKeys.ts`). The controller compares two lists by
 * `pastedSignature` (Inbox `compose/ComposeFiles.tsx`), which moves with it in stage 1 to `reply/fileSignature.ts`;
 * the Inbox's `ComposeFiles.tsx` then re-exports it from there.
 */
export type ReplyDraftFiles = readonly ReplyDraftFileRef[];

/** One box's draft, as the controller uses it (Inbox `replyDraft.ts` `useReplyDraft`). */
export interface ReplyDraftHook {
  /** The thread the draft below was read for (null until the first read answers). */
  loadedFor: string | null;
  draft: InboxReplyDraft | null;
  /** Words typed here that a save refused because the draft changed elsewhere (null: none). */
  conflict: string | null;
  tooLong: boolean;
  /** The last save did not land. */
  failed: boolean;
  /** Saved after a pause in typing. */
  save(text: string, files?: ReplyDraftFiles): void;
  /** The waiting save goes now. */
  flush(): void;
  discard(): void;
  /** Before a Send: the waiting save goes, every save is answered, none runs until `sent` or `release`. The version saved, or null. */
  claim(): Promise<string | null>;
  release(thread?: string): void;
  sent(thread?: string): void;
  /** The box now holds these uploads (by id). */
  boxTook(threadId: string, uploadIds: readonly string[]): void;
  keepMine(text: string, files?: ReplyDraftFiles): void;
  takeTheirs(): InboxReplyDraft | null;
  reload(box?: () => { text: string; files: ReplyDraftFiles } | null): Promise<{ draft: InboxReplyDraft | null; replaceBox: boolean; offered?: string } | undefined>;
}

/** The draft hook's options: a plain host's `store`; a wired host's own options extend these. */
export interface ReplyDraftHookOptions {
  store?: ReplyDraftStore;
}

/** One page of drafts: every box using its `useReplyDraft` shares what it keeps per thread (Inbox `createReplyDraftPage`). */
export interface ReplyDraftPage<Options extends ReplyDraftHookOptions = ReplyDraftHookOptions, Hook extends ReplyDraftHook = ReplyDraftHook> {
  useReplyDraft(threadId: string, options?: Options): Hook;
  /** A file still uploading as the box goes: it lands in that thread's draft when it finishes. */
  landInReplyDraft(threadId: string, upload: Promise<InboxUpload | null>, store?: ReplyDraftStore): Promise<void>;
  /** Words or files wait for a save (a host's leave guard). */
  replyDraftUnsaved(): boolean;
}

/**
 * Where a box keeps its draft and its thread mentions: `create` runs once per box and makes both, so a page is only
 * ever given the scope made with it. The Inbox's makes `createThreadMentions({ keepInBrowser, refs })` and passes it
 * to `createReplyDraftPage({ keepInBrowser, mentions })`. ui's `NO_DRAFTS` (stage 1) keeps nothing: a claim resolves
 * null, save, flush, sent and release do nothing, Discard only clears the box, and no mention is kept.
 */
export interface ReplyDraftEngine<Scope extends ReplyMentionsScope = ReplyMentionsScope, Page extends ReplyDraftPage = ReplyDraftPage> {
  create(options: { keepInBrowser: boolean; refs: MentionRefs }): { mentions: Scope; page: Page };
}

/** The scope a drafts engine makes: what the box's `mentions` and its field part's `useThreadMentions` are typed over. */
export type ReplyDraftScope<Drafts extends ReplyDraftEngine> = ReturnType<Drafts['create']>['mentions'];

/** The box's words, for a long paste's tile and Put back: `value` reads them now; `set` changes them (Inbox `ComposeFilesText`). */
export interface ReplyFilesText {
  value: string;
  set: (next: string) => void;
}

/** The files hook's options: a plain host's; a wired host's own options extend these. */
export interface ReplyFilesOptions {
  text?: ReplyFilesText;
  uploader?: DraftFileUploader;
  /** The box goes while files upload: they are handed over instead of stopped. */
  onUnmountUploads?(uploads: Promise<InboxUpload | null>[]): void;
}

/** One box's files, as the controller uses them (Inbox `compose/ComposeFiles.tsx` `useComposeFiles`). */
export interface ReplyFilesHook {
  files: readonly ComposeFile[];
  uploaded: readonly InboxUpload[];
  uploading: boolean;
  /** The new tiles' keys. */
  add(list: Iterable<File>): string[];
  remove(key: string): void;
  /** Drop tiles without stopping or deleting their uploads (a Send carried them). */
  forget(keys: ReadonlySet<string>): void;
  reset(): void;
  /** Hand over the uploads still on their way and clear the box. */
  detach(): Promise<InboxUpload | null>[];
  current(): readonly ComposeFile[];
  /** True: the paste attached files. */
  paste(event: ClipboardEvent<HTMLElement>): boolean;
  putBack(key: string, field?: HTMLTextAreaElement | null): boolean;
  draftFiles(words?: string): ReplyDraftFileRef[];
  restoreDraft(list: readonly InboxDraftFile[], words: string): void;
  /** The words changed without a render of the hook's host: long pastes' places follow them. */
  follow(): void;
}

/** A file drop on the box (Inbox `compose/ComposeFiles.tsx` `useFileDrop`). */
export interface ReplyFileDrop {
  over: boolean;
  handlers: {
    onDragOver: (event: DragEvent) => void;
    onDragEnter: (event: DragEvent) => void;
    onDragLeave: (event: DragEvent) => void;
    onDrop: (event: DragEvent) => void;
  };
}

/**
 * The box's files: two hooks, called on every render. The Inbox's are `useComposeFiles` and `useFileDrop`. ui's
 * `NO_FILES` (stage 1) takes none: no + menu, no drop overlay, no file paste, no long-paste tile.
 */
export interface ReplyFilesEngine<Options extends ReplyFilesOptions = ReplyFilesOptions, Hook extends ReplyFilesHook = ReplyFilesHook> {
  /** False: the engine takes no file the person picks, so the box draws no + menu (`NO_FILES`). Absent: it takes them. */
  readonly attach?: boolean;
  useFiles(initial: readonly InboxDraftFile[], options: Options): Hook;
  useDrop(onFiles: (files: FileList) => void, enabled?: boolean): ReplyFileDrop;
}

/** What a host may hand the controller beside its store and uploader. Absent: `NO_DRAFTS`, `NO_FILES`. */
export interface ReplyEngines<Drafts extends ReplyDraftEngine = ReplyDraftEngine, Files extends ReplyFilesEngine = ReplyFilesEngine> {
  drafts?: Drafts;
  files?: Files;
}

/**
 * What the controller's host (`ReplyComposerHost`, `reply/replyComposerHost.ts`) gains: it extends this. Absent
 * `engines`: `NO_DRAFTS` and `NO_FILES`. Absent `words`: `REPLY_BOX_WORDS`; the controller hands them to the box and
 * reads `sendFailed` and `uploading` itself. `parts` and `textSize` go to the box as they are; `parts` is typed over
 * the drafts engine's scope, so a part that needs a richer scope is refused here, beside a plainer engine.
 */
export interface ReplyComposerHostSeams<Drafts extends ReplyDraftEngine = ReplyDraftEngine, Files extends ReplyFilesEngine = ReplyFilesEngine> {
  engines?: ReplyEngines<Drafts, Files>;
  words?: Partial<ReplyBoxWords>;
  /** What the box draws from the host (`ReplyBoxProps.parts`). Absent: none of them. */
  parts?: ReplyBoxParts<ReplyDraftScope<Drafts>>;
  /** The row re-measures when it changes (`ReplyBoxProps.textSize`). */
  textSize?: string | number;
}

// ── The box ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The box's words, held outside React state (Inbox `replyText.ts` `ReplyText`, moving to `field/replyText.ts`). */
export interface ReplyBoxText {
  /** The words as they are now. */
  get(): string;
  /** New words: everything that reads them hears it (the same words change nothing). */
  set(text: string): void;
  subscribe(listener: () => void): () => void;
}

/**
 * The box's props (Inbox `components/reply/ReplyBox.tsx`), as the controller builds them. Today's, over ui types,
 * plus `parts`, `words` and `textSize`. `Scope` ties `mentions` to `parts.field` (`ReplyDraftScope` of the engine).
 */
export interface ReplyBoxProps<Scope extends ReplyMentionsScope = ReplyMentionsScope> {
  /** Compact, expanding chat layout. An ordinary thread keeps its reply row. */
  variant?: { kind: 'chat'; action: ReactNode; tools: ReactNode };
  phone: boolean;
  /** The thread the reply answers: its mentions (a dragged row, a pasted link) are taken by its field. */
  threadId: string;
  /** Where the field keeps those mentions: the drafts engine's scope, one per box. Absent: the field part's own. */
  mentions?: Scope;
  // Above the box.
  /** A saved draft is offered (Restore draft). */
  offerShown: boolean;
  onRestoreDraft: () => void;
  /** After a conflict: its line, Keep mine and Discard mine (the bin is Discard mine then too). */
  conflict: DraftConflict | null;
  takeBack: TakeBackState | null;
  /** Over the box: a replaced question's notice. Absent: none. */
  changedNotice?: ReactNode;
  onJump: (target: JumpTarget) => void;
  /** "Draft  Saved 4:51 PM  Discard" (a phone, above the box) or "Not saved …" (a computer, over the row). */
  draftStamp: ReactNode;
  draftAboveRef: RefObject<HTMLDivElement | null>;
  /** The words are longer than a draft holds: `draftStamp` says so. */
  draftNotSaved: boolean;
  /** The last save did not land and is tried again: marked on the box (`data-draft-failed`), not said. */
  draftFailed?: boolean;
  // The box.
  dropOver: boolean;
  dropHandlers: ReplyFileDrop['handlers'];
  onPaste: (event: ClipboardEvent<HTMLDivElement>) => void;
  onClose: () => void;
  quote: InboxReplyQuote | null;
  /** The message `quote` is from, when this thread holds it. */
  quotedMessage: InboxMessageWire | undefined;
  onRemoveQuote: () => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  // The words.
  replyText: ReplyBoxText;
  /** A Send carries the words now: the field shows none. */
  sendingWords: boolean;
  textRef: RefObject<HTMLTextAreaElement | null>;
  /** Absent: no microphone, no voice line, no voice code. */
  voice?: ReplyBoxVoice;
  replyToNames: string;
  placeholder: string;
  /** The asker note's id while it shows: the field is described by it. */
  askerNoteId: string | null;
  /** Absent: no recipient control. */
  recipients?: ReplyBoxRecipients;
  /** Absent: no Skills button, no `/` list, and no skill list is read. */
  skills?: ReplyBoxSkills;
  tags: FieldTags | undefined;
  onChange: (text: string) => void;
  onFieldKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** The field's `enterPicks`: a plain Enter sends here, so a list open on a name being typed has a row active. */
  enterPicks?: boolean;
  // Files.
  files: readonly ComposeFile[];
  onRemoveFile: (key: string) => void;
  onPutBackFile: (key: string, field: HTMLTextAreaElement | null) => void;
  /** The + menu's Attach a file. Absent: no + menu. */
  onAttachFiles?: (list: FileList) => void;
  /** The + menu's Canvas; null where the thread can have none (Attach a file alone). */
  onCanvas?: (() => void) | null;
  onShowFiles: () => void;
  // What goes with the reply.
  draftAnswers: readonly DraftAnswer[];
  draftActions: readonly ActionRow[];
  replySkip: FootSkip;
  dropped: number;
  /** The comments the reply takes, when the thread can have any (the Summary part's pair). */
  comments: ReplyBoxComments | null;
  replySummaryShown: boolean;
  chips: ReactNode;
  fold: boolean;
  onFold: (fold: boolean) => void;
  fitKey: string;
  // Send.
  /** The live-session choice stands in for Send and the bin, and shows under the box. */
  routeChoiceOpen: boolean;
  routeChoice: ReactNode;
  sending: boolean;
  sendRef: RefObject<HTMLButtonElement | null>;
  sendAria: string | undefined;
  /** Send pressed with nothing still uploading. */
  onSend: () => void;
  /** Send pressed while a file still uploads: the box does not send, and the host says why (never silent). */
  onSendWhileUploading: () => void;
  onDiscardDraft: () => void;
  errorLine: ReactNode;
  /** The host's own in the row, after the middle cell (ReplyRow.tsx `aside`). Absent: nothing. */
  aside?: ReactNode;
  /**
   * Off the screen while its Send is on its way: the box stays in the page, hidden, so its field keeps what only it
   * knows (the agents its `@` tags name, undo, the caret) for a Send that does not go.
   */
  away?: boolean;
  // New in ui.
  /** What the box draws from the host. Absent: none of them (ui's own marks). */
  parts?: ReplyBoxParts<Scope>;
  /** Absent: `REPLY_BOX_WORDS`, the Inbox's. */
  words?: Partial<ReplyBoxWords>;
  /** The row re-measures when it changes (the Inbox passes its text size). Absent: never for that reason. */
  textSize?: string | number;
}

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The words that what moves into ui in stage 1 draws or sets: the box, the controller's Send lines, the computer's
 * recipient control and the field's `@` status. Each of those takes `words?: Partial<ReplyBoxWords>`. The defaults
 * (`REPLY_BOX_WORDS`, words.ts) are the Inbox's exactly, so the Inbox passes none. Words drawn by a part (the + menu,
 * the draft lines, the quote line, the summary, the tiles, the `@` picker, the phone's control) and by the host's
 * slots stay with them, and join these when their code moves.
 */
export interface ReplyBoxWords {
  // The box.
  closeTip: string;
  closeLabel: string;
  /** The field's accessible name. */
  replyTo: (names: string) => string;
  /** What the human-only skill line says the instructions go with. */
  destination: string;
  send: string;
  skillsTip: string;
  skillsLabel: string;
  noSkills: string;
  filesCount: (count: number) => string;
  filesCountLabel: (count: number) => string;
  discardTip: string;
  discardLabel: string;
  discardMineTip: string;
  discardMineLabel: string;
  dropToAttach: string;
  /** The status line once questions will be skipped. */
  skipped: (count: number) => string;
  // Send (the controller).
  /** A Send that failed with no message of its own. */
  sendFailed: string;
  /** Send pressed while a file uploads. */
  uploading: string;
  // Who gets the reply (the computer's chip and list).
  recipientTo: string;
  /** The quiet word for a row whose agent's session is gone (`RecipientState` `ended`). */
  recipientEnded: string;
  /** … that reads the Inbox and is not woken (`reader`). */
  recipientReader: string;
  /** … that is live on an older Plannotator (`old`). */
  recipientOld: string;
  recipientCount: (count: number) => string;
  recipientChange: (names: string, ended: boolean, noun: 'reply' | 'message') => string;
  recipientList: (noun: 'reply' | 'message') => string;
  /** A start row's accessible name: a new session of `label`'s agent in `project`. */
  recipientStartLabel: (label: string, project: string) => string;
  /** A start row's folder line. */
  recipientStartIn: (project: string) => string;
  /** A start row whose computer is away. */
  recipientStartsLater: string;
  /** A row's Remove button. */
  recipientRemoveButton: string;
  recipientRemove: (name: string) => string;
  recipientAlso: (name: string) => string;
  recipientTagAnother: string;
  /** The heading over the list's part of agents not in the thread yet (rows with `adds`) and its start row. */
  recipientAddHead: string;
  /** The chip's lead while the reply hands the thread over ("hand off to"), in `recipientTo`'s place. */
  recipientHandTo: string;
  /** A phone's control while the reply hands the thread over, before the agent's mark and name ("Hand off to"). */
  recipientHandOffTo: string;
  /** A live row's word, on hover and focus: hand the thread to that agent. */
  recipientHandOff: string;
  /** The same in a row's ⋯ menu (a phone's sheet, which has no hover). */
  recipientHandOffThread: string;
  /** The one quiet line the ended rows fold behind ("12 ended"). */
  recipientEndedFold: (count: number) => string;
  /** The list's line while the reply goes to an agent whose session has ended: it can be sent, and waits for it. */
  recipientHeld: (name: string) => string;
  /** A row's ⋯ (with `rename`): its accessible name, and its menu's one item. */
  recipientOptions: (name: string) => string;
  recipientRename: string;
  /** An agent with no name and no host, where the list says its agent's name. */
  recipientUnknownAgent: string;
  /** The joiners of a list of names: "Pi, Codex and OpenCode" (the chip's names and its accessible name). */
  listJoin: string;
  listJoinLast: string;
  // The field's `@` status.
  tagsNone: string;
  tagsCount: (count: number) => string;
}

/** The field's own words (`field/ComposerFieldBase.tsx`): it takes `words?: Partial<FieldWords>`. */
export type FieldWords = Pick<ReplyBoxWords, 'tagsNone' | 'tagsCount'>;
