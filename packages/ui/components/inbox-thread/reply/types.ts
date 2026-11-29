/**
 * The reply box's contract in ui: the data it shows, the parts a host hands in, and the engines behind its drafts and
 * files. Each type is the Inbox's own as it is today (its source is named on it), so the Inbox's values fit unchanged
 * and its old paths can re-export these. Nothing here draws or runs.
 *
 * Parts and engines are optional. Absent means not drawn and its code not loaded. A part's members are methods, so a
 * host's own richer types fit (the box hands a part only what that host gave it). Keep a parts or engines object's
 * identity stable for the box's life: a hook part is called on every render.
 */
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode, RefObject } from 'react';
import type { DraftFileUploader, ReplyDraftFileRef, ReplyDraftStore } from '@plannotator/core/inbox-reply-draft';
import type { InboxActionOutcome, InboxAuthor, InboxDraftFile, InboxMessageWire, InboxReplyDraft, InboxReplyMention, InboxUpload } from '@plannotator/core/inbox-types';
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
 * a list the full-screen card draws is not open in the box. The rest is the part's.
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
  labels?: SessionLabels;
  /** The folder a session works in. */
  folderOf?: (session: string) => string;
  /** A phone: the pane its sheet is drawn in. */
  section?: HTMLElement | null;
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
  /** The thread's pane: a phone's sheet is drawn in it. */
  section: HTMLElement | null;
  labels: SessionLabels;
  folderOf: (session: string) => string;
  /** What is sent: a reply, or a new thread's first message. */
  noun?: 'reply' | 'message';
  max?: number;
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

/** Voice in the field: it attaches itself, paints, hides the caret and draws its note. ui never names the voice code. */
export interface FieldVoiceParts {
  /** Puts the session on the field; returns the detach. Called again when `voice.session` changes. */
  attach(voice: FieldVoiceHandle, field: HTMLTextAreaElement): () => void;
  /** A take is live: the field hides its caret and placeholder. */
  hidesCaret(voice: FieldVoiceHandle): boolean;
  paint(voice: FieldVoiceHandle, value: string): ComposerMirrorPaint | undefined;
  Note(props: { voice: FieldVoiceHandle; glide?: boolean }): ReactNode;
}

/** The voice entry's parts: the row's microphone and status line, and the field's. */
export interface ReplyVoiceParts extends FieldVoiceParts {
  MicButton(props: { voice: FieldVoiceHandle; phone: boolean }): ReactNode;
  StatusLine(props: { voice: FieldVoiceHandle; phone: boolean }): ReactNode;
}

/** The reply's voice (Inbox `components/reply/replyBoxSeams.ts`). Absent: no microphone, no voice line, no voice code. */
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

/** Where a box's thread mentions are kept: what the controller reads at a Send. The host's own scope has more. */
export interface ReplyMentionsScope {
  mentionsFor(threadId: string, text: string): readonly InboxReplyMention[];
}

/** What the field hands its thread-mentions part (Inbox `replyMentions.tsx` `ReplyMentionsHost`). */
export interface FieldMentionsHost {
  threadId: string;
  text: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  wrapRef: RefObject<HTMLDivElement | null>;
  /** A dictation take is live: what goes in lands at the end of the words. */
  voiceLive: boolean;
  /** A field that takes no mentions: nothing runs. */
  off?: boolean;
  /** The box's scope, from the draft engine's `createMentions`. */
  scope?: ReplyMentionsScope;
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

/** One row of the `@` picker (Inbox `tags.ts`). */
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

/** `@` tags in the field (Inbox `components/ComposerFieldBase.tsx` `InboxComposerTags`). */
export interface FieldTags {
  options: readonly TagOption[];
  /** The sessions the text still tags, in order, every time they change. */
  onChange: (ids: readonly string[]) => void;
  /** The one line under the field while the text tags an agent that does not own the thread. Absent: the Notes part. */
  note?: (props: { id: string; tagged: readonly TagOption[]; focusField: () => void }) => ReactNode;
}

/** The `@` picker's pieces (Inbox `tags.ts`, `components/TagPicker.tsx`). The field needs both this part and `tags`. */
export interface FieldTagsPart {
  people(options: readonly TagOption[]): MentionPerson[];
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

/** The field's Inbox-only pieces. Absent: `@` is plain text, no thread mentions, ui's own skill row icon. */
export interface FieldParts {
  tags?: FieldTagsPart;
  /** A hook: called on every render of the field while the part is given. */
  useThreadMentions?(host: FieldMentionsHost): FieldThreadMentions;
  /** The skill list row's icon (the Inbox's Plannotator mark on its built-ins). */
  skillRowIcon?(entry: SkillCatalogEntry): ReactNode;
}

// ── The box's parts ───────────────────────────────────────────────────────────────────────────────────────────────

/** A host mark (Inbox `icons.tsx` `HostMark`: with `agent`, that agent's face). */
export interface HostMarkProps {
  host: string | null | undefined;
  big?: boolean;
  agent?: string | null;
  script?: boolean;
}

/**
 * What the box draws from the host. Each is absent unless given, and then not drawn, except the marks (absent: ui's
 * own, `inbox-thread/icons`). FileTiles is needed with a files engine.
 */
export interface ReplyBoxParts {
  field?: FieldParts;
  FileTiles?(props: { files: readonly ComposeFile[]; onRemove: (key: string) => void; onPutBack?: (key: string) => void }): ReactNode;
  /** The row's +: Attach a file, and Canvas when `onCanvas` is given. */
  PlusMenu?(props: { phone: boolean; iconSize: number; onFiles: (files: FileList) => void; onCanvas: (() => void) | null }): ReactNode;
  Answers?(props: { answers: readonly DraftAnswer[]; onJump: (target: JumpTarget) => void }): ReactNode;
  Actions?(props: { actions: readonly ActionRow[]; onJump?: (target: JumpTarget) => void }): ReactNode;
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

// ── Engines: drafts and files ─────────────────────────────────────────────────────────────────────────────────────

/** The files a reply draft keeps beside its words (Inbox `replyDraftKeys.ts`). */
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
 * Where a box keeps its draft and its thread mentions: made once per box. The Inbox's are `createThreadMentions` and
 * `createReplyDraftPage`. ui's `NO_DRAFTS` (stage 1) keeps nothing: a claim resolves null, save, flush, sent and
 * release do nothing, Discard only clears the box, and no mention is kept.
 */
export interface ReplyDraftEngine<Scope extends ReplyMentionsScope = ReplyMentionsScope, Page extends ReplyDraftPage = ReplyDraftPage> {
  createMentions(options: { keepInBrowser: boolean; refs: MentionRefs }): Scope;
  createPage(options: { keepInBrowser: boolean; mentions: Scope }): Page;
}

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
  useFiles(initial: readonly InboxDraftFile[], options: Options): Hook;
  useDrop(onFiles: (files: FileList) => void, enabled?: boolean): ReplyFileDrop;
}

/** What a host may hand the controller beside its store and uploader. Absent: `NO_DRAFTS`, `NO_FILES`. */
export interface ReplyEngines<Drafts extends ReplyDraftEngine = ReplyDraftEngine, Files extends ReplyFilesEngine = ReplyFilesEngine> {
  drafts?: Drafts;
  files?: Files;
}

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every word the box, its recipient control and its field say, as `words?: Partial<ReplyBoxWords>`. The defaults
 * (`REPLY_BOX_WORDS`, words.ts) are the Inbox's exactly, so the Inbox passes none. The parts' own words (the quote
 * line, the summary, the tiles, the `@` picker) stay with the parts.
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
  // The + menu.
  plusLabel: string;
  plusMenuLabel: string;
  attachFile: string;
  canvas: string;
  // Send.
  sendFailed: string;
  uploading: string;
  // The draft lines.
  draft: string;
  draftOffer: string;
  restoreDraft: string;
  keepMine: string;
  discardMine: string;
  notSaved: string;
  notSavedTooLong: string;
  conflict: (sentElsewhere: boolean) => string;
  // Who gets the reply.
  recipientTo: string;
  recipientState: Readonly<Record<Exclude<RecipientState, 'live'>, string>>;
  recipientCount: (count: number) => string;
  recipientChange: (names: string, ended: boolean, noun: 'reply' | 'message') => string;
  recipientList: (noun: 'reply' | 'message') => string;
  recipientRemove: (name: string) => string;
  recipientAlso: (name: string) => string;
  recipientTagAnother: string;
  // The field's `@` status.
  tagsNone: string;
  tagsCount: (count: number) => string;
}
