/**
 * The reply box's controller: one hook owns the words, the draft, the files, who gets the reply and Send, so a host
 * hands in what it has (replyComposerHost.ts, whose note states every rule) and renders `<ReplyBox {...box.props} />`.
 * The guards that keep a person's words live here, where no host can pass them by:
 *
 * 1. A Send while any file uploads is refused, from the button and from ⌘/Ctrl+Enter alike: the host is not called
 *    and the line says why.
 * 2. A draft save waiting in the typing pause is written before `host.send` runs, every save on its way is answered,
 *    and none runs while the Send is out (replyDraft.ts `claim`); after it, none queued before brings the draft back
 *    (`sent`), and none clears a draft the box's words are not in (`result.draft` null).
 * 3. `host.send` rejecting keeps the words and files and shows its message; resolving empties the box.
 * 4. One Send at a time per thread, and the box read-only while it is out: nothing typed or attached meanwhile.
 * 5. A refused draft save (a conflict) never replaces the box's words; saving waits for the host's choice.
 *
 * Each controller has its own mentions scope and draft page (its drafts engine's `create`), so two boxes (even on one
 * thread) share nothing, and with `browserStorage: false` neither keeps anything in the browser. With no engines
 * (engines.ts `NO_DRAFTS`, `NO_FILES`) nothing is kept at all and no file is taken. The Inbox's thread pane
 * (Thread.tsx) is a wired host (replyComposerWiring.ts): it hands in its own page, mentions, hook options and Send, and
 * keeps 2, 3 and 5 itself.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject, type SetStateAction } from 'react';
import type { InboxDraftFile } from '@plannotator/core/inbox-types';
import { inOpenCodeFence, isImeCompositionKey, isSendEnter } from '../../../utils/commentSubmitKey';
import { useReplyHasWords, useReplyTextStore } from '../field/replyText';
import { NO_DRAFTS, NO_FILES } from './engines';
import { pastedSignature } from './fileSignature';
import type { ReplyComposerDraft, ReplyComposerHost, ReplyDraftConflict, ReplyDraftsNeedStore, ReplySendResult, ReplyComposerSlotsOf } from './replyComposerHost';
import { hostSeams, NO_MENTION_REFS } from './replyComposerSeams';
import type { ReplyComposerWiredHost, ReplyComposerWiringView, ReplyDraftHookOf, ReplyFilesHookOf } from './replyComposerWiring';
import type { ReplyBoxProps, ReplyBoxRecipients, ReplyBoxText, ReplyBoxVoice, ReplyDraftEngine, ReplyDraftScope, ReplyFilesEngine, ReplyMentionsScope } from './types';
import { REPLY_BOX_WORDS } from './words';

/** The outside surfaces' way in: a closed foot, full screen's card, a pane drop, shortcuts, a row's Mention in reply. */
export interface ReplyComposerHandle<Scope extends ReplyMentionsScope = ReplyMentionsScope> {
  isOpen: boolean;
  /** Open the box; the field takes focus. */
  open: () => void;
  /** Close the box: the words stay, saved as the draft. */
  close: () => void;
  /** The live words (full screen's card writes into the same store). */
  replyText: ReplyBoxText;
  /** Files from outside the box (a drop on the pane). Nothing while a Send is out. */
  addFiles: (list: FileList) => void;
  /** The same guarded Send as the button's. */
  send: () => Promise<void>;
  /** A Send of this thread is out. */
  sending: boolean;
  /** The host gave up on the Send that is out: the box is free again, words and files kept; its settling is ignored. */
  cancel: () => void;
  /** The box's draft: its conflict, its not-saved states and the choices that resume saving. */
  draft: ReplyComposerDraft;
  /** This box's mentions scope, its drafts engine's (the Inbox's `requestMention` puts a thread in its words). */
  mentions: Scope;
  /** Whether words or files wait for a draft save (a host's leave guard). */
  unsaved: () => boolean;
  /** Discard, as the bin's: nothing while a Send is out. */
  discard: () => void;
  /** The field and the Send button. */
  textRef: RefObject<HTMLTextAreaElement | null>;
  sendRef: RefObject<HTMLButtonElement | null>;
}

/**
 * A wired host's handle (replyComposerWiring.ts): what the Inbox's pane may call. Not `cancel` (it would release the
 * pane's draft claim mid-Send), `open` / `close` (the box's open state is the pane's), nor the draft's choices (they
 * would pass by the pane's own words handler); `wired` is its reads of the draft and files hooks, as its engines give
 * them.
 */
export type ReplyComposerWiredHandle<Drafts extends ReplyDraftEngine = ReplyDraftEngine, Files extends ReplyFilesEngine = ReplyFilesEngine> = Omit<
  ReplyComposerHandle<ReplyDraftScope<Drafts>>,
  'cancel' | 'open' | 'close' | 'draft'
> & {
  draft: Omit<ReplyComposerDraft, 'keepMine' | 'takeTheirs' | 'reload'>;
  /** Also the line under the box: the pane's own lines are set here, so the controller's clears reach them. */
  wired: { draft: ReplyDraftHookOf<Drafts>; files: ReplyFilesHookOf<Files>; error: string | null; setError: (line: SetStateAction<string | null>) => void };
};

/**
 * The box's props, with the host's own types for what it gave (`Given`: its slots and its voice) as it gave them.
 * Render `<ReplyBox {...box.props} />`.
 */
export interface ReplyComposerBox<Scope extends ReplyMentionsScope = ReplyMentionsScope, Given = unknown> {
  readonly props: ReplyBoxProps<Scope> & Given;
}

/** What a host of these types gets back as `box`. */
type BoxOf<Drafts extends ReplyDraftEngine, Slots, Voice> = ReplyComposerBox<ReplyDraftScope<Drafts>, Slots & { voice?: Voice }>;

const NO_DROP = () => {};
const NO_DRAFT_FILES: readonly InboxDraftFile[] = [];

export function useReplyComposer<
  Drafts extends ReplyDraftEngine = ReplyDraftEngine,
  Files extends ReplyFilesEngine = ReplyFilesEngine,
  Slots extends ReplyComposerSlotsOf<Drafts> = ReplyComposerSlotsOf<Drafts>,
  Voice extends ReplyBoxVoice = ReplyBoxVoice,
>(host: ReplyComposerWiredHost<Drafts, Files, Slots, Voice>): { box: BoxOf<Drafts, Slots, Voice>; handle: ReplyComposerWiredHandle<Drafts, Files> };
export function useReplyComposer<
  Drafts extends ReplyDraftEngine = ReplyDraftEngine,
  Files extends ReplyFilesEngine = ReplyFilesEngine,
  Slots extends ReplyComposerSlotsOf<Drafts> = ReplyComposerSlotsOf<Drafts>,
  Voice extends ReplyBoxVoice = ReplyBoxVoice,
>(host: ReplyComposerHost<Drafts, Files, Slots, Voice> & ReplyDraftsNeedStore): { box: BoxOf<Drafts, Slots, Voice>; handle: ReplyComposerHandle<ReplyDraftScope<Drafts>> };
/** Either host, for a wrapper that hands both on (the Inbox's old path): the handle is the one the host's kind gives. */
export function useReplyComposer<
  Drafts extends ReplyDraftEngine = ReplyDraftEngine,
  Files extends ReplyFilesEngine = ReplyFilesEngine,
  Slots extends ReplyComposerSlotsOf<Drafts> = ReplyComposerSlotsOf<Drafts>,
  Voice extends ReplyBoxVoice = ReplyBoxVoice,
>(
  host: (ReplyComposerHost<Drafts, Files, Slots, Voice> & ReplyDraftsNeedStore) | ReplyComposerWiredHost<Drafts, Files, Slots, Voice>,
): { box: BoxOf<Drafts, Slots, Voice>; handle: ReplyComposerHandle<ReplyDraftScope<Drafts>> | ReplyComposerWiredHandle<Drafts, Files> };
export function useReplyComposer(host: ReplyComposerHost | ReplyComposerWiredHost): { box: ReplyComposerBox; handle: ReplyComposerHandle | ReplyComposerWiredHandle } {
  const hostRef = useRef(host);
  hostRef.current = host;
  const { threadId } = host;
  const threadRef = useRef(threadId);
  threadRef.current = threadId;
  /** A wired host (the Inbox's pane) keeps its page, mentions, hook options and Send flow: replyComposerWiring.ts. */
  const wiring = 'wiring' in host ? host.wiring : null;
  const wiredView = (): ReplyComposerWiringView | null => {
    const now = hostRef.current;
    return 'wiring' in now ? now.wiring.view() : null;
  };
  const plain = (): ReplyComposerHost => hostRef.current as ReplyComposerHost;
  /** The words, the host's over ui's (the Inbox's): read when a line is set. */
  const words = () => ({ ...REPLY_BOX_WORDS, ...hostRef.current.words });
  // The engines, as the box mounts (each is hooks or a factory: one for the box's life). None: nothing kept, no files.
  const [filesEngine] = useState(() => host.engines?.files ?? NO_FILES);
  /** The engine takes files the person picks (`attach`, absent: it does): only then is there a + menu. */
  const takesFiles = filesEngine.attach !== false;
  // Per box: its mentions, its draft page and its wrappers of the host's store and uploader (nothing at module level).
  const [seams] = useState(() => (wiring ? null : hostSeams(plain)));
  const [made] = useState(() =>
    wiring ? null : (plain().engines?.drafts ?? NO_DRAFTS).create({ keepInBrowser: plain().browserStorage, refs: plain().mentionRefs ?? NO_MENTION_REFS }),
  );
  const [mentions] = useState(() => wiring?.mentions ?? made!.mentions);
  const [page] = useState(() => wiring?.page ?? made!.page);
  const replyText = useReplyTextStore();
  const draft = page.useReplyDraft(threadId, wiring ? wiring.draft : seams!.store ? { store: seams!.store } : {});
  const hasWords = useReplyHasWords(replyText, draft.failed); // Only a failed save has a line that depends on the words.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [open, setOpen] = useState(true);
  const focusNext = useRef(false);
  /**
   * The line under the box. A plain host's is per thread (a Send that failed while another thread showed says so when
   * it is back). A wired host's own lines live here too (`handle.wired.setError`), so files coming in clear it the same
   * way for both; it has one line for the pane, whatever thread it shows (as the Inbox's own state was): its arrival on
   * another thread sets that thread's line, and until then the line stays as it was.
   */
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const lineKey = (target: string) => ('wiring' in hostRef.current ? '' : target);
  const setErrorFor = (target: string, line: SetStateAction<string | null>) =>
    setErrors((now) => {
      const key = lineKey(target);
      const was = now.get(key) ?? null;
      const value = typeof line === 'function' ? line(was) : line;
      if (was === value) return now;
      const next = new Map(now);
      if (value === null) next.delete(key);
      else next.set(key, value);
      return next;
    });
  /** The shown thread's line, as a host sets it: one function for the box's life, as a state setter is. */
  const [setError] = useState(() => (line: SetStateAction<string | null>) => setErrorFor(threadRef.current, line));
  /** Threads with a Send out, and each one's press (a ref, so a second press in the same frame sees it). */
  const out = useRef(new Map<string, number>());
  const pressSeq = useRef(0);
  const [outFor, setOutFor] = useState<readonly string[]>([]);
  const syncOut = () => setOutFor([...out.current.keys()]);
  /**
   * A Send of the shown thread is out. A wired host says so itself (`view().sending`): its Send reads who is still
   * running before it starts (the words typed meanwhile count), and only then holds the box.
   */
  const busy = () => wiredView()?.sending ?? out.current.has(threadRef.current);
  /** Files may not change: a Send is out. A wired host's Send keeps a file added meanwhile in the box: never for it. */
  const filesBusy = () => !('wiring' in hostRef.current) && busy();
  /** The thread whose good Send's discard was rejected. */
  const [clearFailed, setClearFailed] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const sendRef = useRef<HTMLButtonElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const draftAboveRef = useRef<HTMLDivElement | null>(null);

  const files = filesEngine.useFiles(
    NO_DRAFT_FILES,
    wiring
      ? {
          ...wiring.files,
          text: {
            get value() {
              return replyText.get();
            },
            set: (text) => wiring.files.setText(text),
          },
        }
      : {
          uploader: seams!.uploader,
          text: {
            get value() {
              return replyText.get();
            },
            set: (text) => change(text),
          },
          // The box goes while files upload: each lands in its thread's draft when it finishes.
          onUnmountUploads: (uploads) => {
            for (const upload of uploads) void page.landInReplyDraft(threadRef.current, upload, seams!.store);
          },
        },
  );
  const addFiles = (list: Iterable<File>) => {
    if (filesBusy()) return;
    files.add(list);
    setErrorFor(threadRef.current, null);
  };
  const drop = filesEngine.useDrop((list) => addFiles(list));

  /** The words changed: the draft saves them after a pause, with the files beside them. Read-only while a Send is out. */
  const change = (text: string) => {
    if (busy()) return;
    const view = wiredView();
    if (view) return view.change(text);
    replyText.set(text);
    files.follow();
    draftRef.current.save(text, files.draftFiles(text));
  };

  // A file finished uploading or a tile was removed: the draft keeps the tiles as they are now (never while a Send is out).
  const filesNow = pastedSignature(files.draftFiles());
  const filesSaved = useRef(filesNow);
  useEffect(() => {
    if (wiring || filesNow === filesSaved.current) return;
    filesSaved.current = filesNow;
    if (busy()) return;
    const text = replyText.get();
    draftRef.current.save(text, files.draftFiles(text));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filesNow]);

  /** The box takes a draft's words and files (it opened, a read replaced them, Discard mine). */
  const takeIn = (target: string, body: string, list: readonly InboxDraftFile[]) => {
    replyText.set(body);
    files.restoreDraft(list, body);
    const held = files.draftFiles();
    filesSaved.current = pastedSignature(held);
    draftRef.current.boxTook(target, held.map((file) => file.upload_id));
  };

  // The thread's draft, once read, comes back into an untouched box: its words and its files.
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (wiring || draft.loadedFor !== threadId || restoredFor.current === threadId) return;
    restoredFor.current = threadId;
    const saved = draft.draft;
    if (!saved || replyText.get() !== '' || files.current().length > 0) return;
    takeIn(threadId, saved.body, saved.files ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.loadedFor, threadId]);

  const chosenOf = (now: ReplyComposerHost | ReplyComposerWiredHost): readonly string[] => ('recipients' in now ? now.recipients?.chosen : undefined) ?? [];
  const [to, setTo] = useState<readonly string[]>(() => chosenOf(host));
  const toRef = useRef(to);
  toRef.current = to;
  // The host's choice, whenever it changes (not only as the box mounts).
  const chosenKey = chosenOf(host).join('\n');
  const chosenSeen = useRef(chosenKey);
  useEffect(() => {
    if (chosenSeen.current === chosenKey) return;
    chosenSeen.current = chosenKey;
    setTo(chosenOf(hostRef.current));
  }, [chosenKey]);
  /** Who the reply goes to as the picker shows it: the ids it lists, in order, at most `maxRecipients`. */
  const toNow = (): readonly string[] => {
    const list = 'wiring' in hostRef.current ? undefined : plain().recipients;
    if (!list) return [];
    const ids = toRef.current.filter((id) => list.rows.some((row) => row.session === id));
    return list.maxRecipients && list.maxRecipients > 0 ? ids.slice(0, list.maxRecipients) : ids;
  };
  const [listOpen, setListOpen] = useState(false);
  const recipients: ReplyBoxRecipients | undefined = 'wiring' in host ? undefined : host.recipients
    ? {
        rows: host.recipients.rows,
        chosen: toNow().map((id) => host.recipients!.rows.find((row) => row.session === id)!),
        open: listOpen,
        onOpen: setListOpen,
        onChange: setTo,
        maxRecipients: host.recipients.maxRecipients,
        labels: host.recipients.labels,
        folderOf: host.recipients.folderOf,
      }
    : undefined;

  // Another thread: a new box. The words and files were this thread's (its draft keeps them: the save waiting goes
  // to it as the draft hook moves on, and uploads still on their way land in it); none of them stays for the next.
  const shownFor = useRef(threadId);
  useLayoutEffect(() => {
    const was = shownFor.current;
    if (was === threadId) return;
    shownFor.current = threadId;
    // A wired host's pane moves to another thread itself (its words, files and their draft).
    if (wiring) return;
    for (const upload of files.detach()) void page.landInReplyDraft(was, upload, seams!.store);
    files.reset();
    replyText.set('');
    filesSaved.current = '';
    chosenSeen.current = chosenOf(hostRef.current).join('\n');
    setTo(chosenOf(hostRef.current));
    setListOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadId]);

  /** The box's words and files saved again (a Send that did not go, or one given up). */
  const saveBox = (target: string) => {
    if (threadRef.current !== target) return;
    const text = replyText.get();
    draftRef.current.save(text, files.draftFiles(text));
  };

  const send = async (): Promise<void> => {
    const thread = threadRef.current;
    const next = wiredView()?.sendNext;
    if (next) return next();
    // (4) One Send at a time.
    if (out.current.has(thread)) return;
    if ('wiring' in hostRef.current) return sendWired(hostRef.current, thread);
    const now = plain();
    // (1) Never while a file uploads: the host is not called.
    if (files.uploading) {
      setErrorFor(thread, now.uploadingLine ?? words().uploading);
      return;
    }
    if (now.voice?.handle.busy || now.voice?.handle.others.busy) return;
    const body = replyText.get().trim();
    const carried = files.uploaded.map((upload) => upload.upload_id);
    if (body === '' && carried.length === 0 && !now.hasOtherContent?.()) return;
    const press = ++pressSeq.current;
    out.current.set(thread, press);
    syncOut();
    setErrorFor(thread, null);
    const result: Omit<ReplySendResult, 'draft'> = {
      threadId: thread,
      body,
      mentions: mentions.mentionsFor(thread, body),
      to: toNow(),
      reply_to: now.replyTo ?? null,
      files: carried,
      ...(now.extra ? { extra: now.extra() } : {}),
    };
    const given = () => out.current.get(thread) !== press;
    let version: string | null = null;
    try {
      // (2) The waiting save goes now, every save is answered, and none runs until `sent` or `release`.
      version = await draftRef.current.claim();
      if (given()) {
        // Given up while the claim was answered: the thread's saves run again.
        draftRef.current.release(thread);
        saveBox(thread);
        return;
      }
      await now.send({ ...result, draft: version });
    } catch (failed) {
      if (given()) return;
      // (3) Not sent: the words and files stay, saved again as they are now.
      out.current.delete(thread);
      syncOut();
      draftRef.current.release(thread);
      saveBox(thread);
      setErrorFor(thread, failed instanceof Error && failed.message.trim() !== '' ? failed.message : words().sendFailed);
      return;
    }
    if (given()) return;
    // Sent: the files it carried leave the box, the words go, and the box is free at once.
    if (threadRef.current === thread) {
      const went = new Set(carried);
      files.forget(new Set(files.current().filter((file) => file.upload && went.has(file.upload.upload_id)).map((file) => file.key)));
      replyText.set('');
      // What the tiles hold once those are forgotten (the files hook's own list changes on its next render).
      filesSaved.current = pastedSignature(files.draftFiles('').filter((file) => !went.has(file.upload_id)));
    }
    out.current.delete(thread);
    syncOut();
    setClearFailed((was) => (was === thread ? null : was));
    // The draft: cleared by the host's send, or by one discard of the version the words were saved as. None holds
    // them (null): the server's draft is another window's, and stays. No store of the host's: it has no drafts
    // engine (one without a store is a type error, `ReplyDraftsNeedStore`), so nothing was kept to clear.
    const store = now.draftStore;
    if (now.sendClearsDraft || version === null || !store) return draftRef.current.sent(thread);
    // Saves of the next words wait for that discard (none races it); the box takes them meanwhile.
    const finish = () => {
      if (out.current.has(thread)) return;
      draftRef.current.sent(thread);
      if (threadRef.current === thread && (replyText.get() !== '' || files.current().length > 0)) saveBox(thread);
    };
    store.discard(thread, { base: version }).then(finish, () => {
      setClearFailed(thread);
      finish();
    });
  };

  /**
   * A wired host's press: its own Send runs whole (its gates, the draft's claim and clear, the box, its line), called
   * at once (in the press, so what the host set for this press is still there); the box stays read-only until it
   * ends. Nothing here renders: the host's own `sending` draws the box busy.
   */
  const sendWired = async (now: ReplyComposerWiredHost, thread: string): Promise<void> => {
    const press = ++pressSeq.current;
    out.current.set(thread, press);
    const body = replyText.get().trim();
    try {
      await now.send({
        threadId: thread,
        body,
        mentions: mentions.mentionsFor(thread, body),
        to: [],
        reply_to: now.replyTo ?? null,
        files: files.uploaded.map((upload) => upload.upload_id),
        draft: null,
        ...(now.extra ? { extra: now.extra() } : {}),
      });
    } finally {
      if (out.current.get(thread) === press) out.current.delete(thread);
    }
  };

  const cancel = () => {
    const thread = threadRef.current;
    if (!out.current.has(thread)) return;
    out.current.delete(thread);
    syncOut();
    draftRef.current.release(thread);
    saveBox(thread);
  };

  const close = () => {
    draftRef.current.flush();
    setOpen(false);
  };

  const onFieldKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      // The chord is spent here: the host's own Send key (a window listener) never sees it.
      event.stopPropagation();
      if (!wiredView()?.chord()) void send();
    } else if (isSendEnter(event)) {
      const ready = wiredView()?.enterSends;
      if (!ready || inOpenCodeFence(event.currentTarget.value, event.currentTarget.selectionStart)) return;
      // Spent here whatever it does, so a second Enter right after a Send adds no line and reaches no shortcut.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || !ready()) return;
      if (!wiredView()?.chord()) void send();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      // An input method's Escape ends its composition, never the box.
      if (isImeCompositionKey(event.nativeEvent)) return;
      event.preventDefault();
      const view = wiredView();
      if (view) view.escape();
      else close();
    }
  };

  /** The box shows a Send out (a wired host's own `sending`: read as the box is drawn, never as the hook is called). */
  const sendingNow = () => wiredView()?.sending ?? outFor.includes(threadId);
  // Only a separate draft can take edits while the outgoing one is claimed.
  useEffect(() => {
    if (textRef.current) textRef.current.readOnly = sendingNow() && !wiredView()?.nextText;
  });
  // Opened through the handle: the field takes focus once it is drawn.
  useEffect(() => {
    if (!focusNext.current || !textRef.current) return;
    focusNext.current = false;
    textRef.current.focus();
  });

  // A conflict raised: the host hears it, with the store's own refusal and the draft it holds now.
  const conflict: ReplyDraftConflict | null =
    draft.conflict === null ? null : { threadId, mine: draft.conflict, theirs: draft.draft, refusal: seams?.refusals.get(threadId) ?? null };
  const conflictRef = useRef(conflict);
  conflictRef.current = conflict;
  const raised = conflict !== null;
  useEffect(() => {
    if (raised && conflictRef.current) hostRef.current.onDraftConflict?.(conflictRef.current);
  }, [raised, threadId]);

  const draftHandle: ReplyComposerDraft = {
    current: draft.draft,
    conflict,
    tooLong: draft.tooLong,
    failed: draft.failed,
    clearFailed: clearFailed === threadId,
    keepMine: () => {
      if (busy()) return;
      const text = replyText.get();
      draftRef.current.keepMine(text, files.draftFiles(text));
    },
    takeTheirs: () => {
      if (busy()) return;
      const theirs = draftRef.current.takeTheirs();
      takeIn(threadRef.current, theirs?.body ?? '', theirs?.files ?? []);
    },
    reload: async () => {
      const target = threadRef.current;
      const answer = await draftRef.current.reload(() => ({ text: replyText.get(), files: files.draftFiles(replyText.get()) }));
      if (!answer || threadRef.current !== target || busy()) return;
      if (answer.offered !== undefined) return takeIn(target, answer.offered, answer.draft?.files ?? []);
      if (answer.replaceBox) takeIn(target, answer.draft?.body ?? '', answer.draft?.files ?? []);
    },
  };

  const discard = () => {
    if (busy()) return;
    const view = wiredView();
    if (view) return view.discard();
    draftRef.current.discard();
    replyText.set('');
    files.reset();
    // The tiles went with the draft: no save of an empty box follows the discard.
    filesSaved.current = '';
    setErrorFor(threadRef.current, null);
  };

  const error = errors.get(lineKey(threadId)) ?? null;
  /** The box's props, built as they are read (a wired host's view is read then, never as the hook is called). */
  const buildProps = (): ReplyBoxProps => {
    const view = wiredView();
    const slots = view ? view.slots : (plain().slots ?? {});
    return {
      phone: host.phone ?? false,
      offerShown: false,
      onRestoreDraft: NO_DROP,
      conflict: null,
      takeBack: null,
      onJump: NO_DROP,
      draftStamp: null,
      draftAboveRef,
      quote: null,
      quotedMessage: undefined,
      onRemoveQuote: NO_DROP,
      scrollRef,
      replyToNames: host.replyToNames ?? '',
      placeholder: host.placeholder ?? '',
      askerNoteId: null,
      tags: undefined,
      onShowFiles: NO_DROP,
      draftAnswers: [],
      draftActions: [],
      replySkip: { count: 0, keepOpen: true, onToggle: NO_DROP },
      dropped: 0,
      comments: null,
      replySummaryShown: false,
      chips: null,
      fold: false,
      onFold: NO_DROP,
      fitKey: '',
      routeChoiceOpen: false,
      routeChoice: null,
      sendAria: undefined,
      ...slots,
      // What the controller owns comes last: a slot never stands in for it.
      threadId,
      mentions,
      replyText: view?.nextText ?? replyText,
      sendingWords: !view?.nextText && (view?.sendingWords ?? false),
      textRef,
      voice: view ? view.voice : plain().voice,
      skills: view ? view.skills : plain().skills,
      recipients: view ? view.recipients : recipients,
      onChange: view?.nextText?.set ?? change,
      onFieldKeyDown,
      enterPicks: !!view?.enterSends,
      files: view?.nextText ? files.files.filter(f => view.nextFiles?.has(f.key)) : files.files,
      onRemoveFile: (key) => {
        if (!filesBusy()) files.remove(key);
      },
      onPutBackFile: (key, field) => {
        if (!filesBusy()) files.putBack(key, field);
      },
      // No files engine: no + menu.
      onAttachFiles: takesFiles
        ? (list) => {
            if (filesBusy()) return;
            const now = wiredView();
            if (!now) return addFiles(list);
            now.attach(list);
            setErrorFor(threadRef.current, null);
          }
        : undefined,
      onPaste: (event) => {
        if (filesBusy()) return;
        if (files.paste(event)) setErrorFor(threadRef.current, null);
      },
      dropOver: drop.over,
      dropHandlers: drop.handlers,
      sending: sendingNow() && !view?.sendNext,
      sendRef,
      onSend: () => void send(),
      onSendWhileUploading: () => void send(),
      onDiscardDraft: discard,
      onClose: view ? view.close : close,
      // "Not saved" goes in the host's own line (`slots.draftStamp`); with none, no empty line is drawn. Never beside a
      // conflict (its own line says it), and a save that did not land says so only while the box holds something.
      draftNotSaved: draft.conflict === null && (draft.tooLong || (draft.failed && (hasWords || files.files.length > 0))) && slots.draftStamp != null,
      errorLine: view ? view.errorLine : error === null ? null : (
        <div className="ib-error" role="alert">
          {error}
        </div>
      ),
      // The host's seams, as it gave them.
      parts: host.parts,
      // A wired host's view may change a word for now (the Inbox's "Trust and start" on Send), over its own.
      words: view?.words ? { ...host.words, ...view.words } : host.words,
      textSize: host.textSize,
    };
  };

  return {
    box: {
      get props() {
        return buildProps();
      },
    },
    handle: {
      get isOpen() {
        return wiredView()?.open ?? open;
      },
      open: () => {
        if (textRef.current) textRef.current.focus();
        else focusNext.current = true;
        setOpen(true);
      },
      close,
      replyText,
      addFiles: (list) => addFiles(list),
      send,
      get sending() {
        return sendingNow();
      },
      cancel,
      draft: draftHandle,
      mentions,
      unsaved: () => page.replyDraftUnsaved(),
      discard,
      textRef,
      sendRef,
      ...(wiring ? { wired: { draft, files, error, setError } } : {}),
    },
  };
}
