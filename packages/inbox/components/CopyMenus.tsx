import { PaneCanMarkRead } from '../panes/paneReadMenu';
import { useContext, cloneElement, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react';
import { Menu } from '@base-ui/react/menu';
import { isInboxNote, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';
import type { ThreadAttachCommand } from '@plannotator/core/inbox-wire-models';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { focusAfterSwap, SnoozeTimes, type SnoozeView } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { matchesShortcutBinding } from '@plannotator/ui/shortcuts';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { isEditableTarget, keyTarget } from '../shortcuts/guards';
import { useShortcutAria } from '../shortcuts/hint';
import { copyAuthor, copyMarkdown, messageMarkdown, threadMarkdown } from '../copyMarkdown';
import { plural, shortAgentName, whenTime } from '../format';
import { Icon, type IconName } from '../icons';
import { decisionExportUrl, threadHasQuestionCards } from '../decisionExport';
import { canPostDecisionsOn, useThreadPulls } from '../threadPulls/ThreadPulls';
import { PostOnPullGroup, useDecisionsPostTo } from '../threadPulls/PostOnPull';
import { Tip } from './Tip';
import { PhoneMenuSheet } from './PhoneMenuSheet';
import { useThreadTags } from '../threadTags';
import { AddTagItem, AddTagList } from './AddTagMenu';
import { useMessageArm } from '../messageArming';
import type { InboxToastModel } from './Toast';
import { TAKE_BACK_LABEL } from '../takeBack';
import { PaneMenuItems } from '../panes/PaneMenu';
import { PaneMenuItem } from '../threadPane/PaneMenuItem';
import { WorkerMenuItems, type WorkerSteps } from '../coordinator/WorkerMenuItems';
import { QuestionsOnlyMenuItem } from '../thread/QuestionsOnlyMenuItem';
import { TickRailMenuItem } from '../parts/TickRailMenu';
import { CoordinatorMenuItem } from '../coordinator/CoordinatorMenuItem';
import { ThreadDetailsItem, type ThreadDetailsProps } from '../parts/ThreadDetails';
import { useIsCoordinatorChat } from '../coordinator/coordinatorStore';
import { askNewThreadFromMessage, NEW_THREAD_FROM_MESSAGE_LABEL, newThreadFromMessageOffered, newThreadFromMessageSending } from '../thread/newThreadFromMessage';
import { useThreadShipMenu } from '../pulls/ThreadShip';
import type { MessageReactApi } from '../thread/messageReact';
import { MenuEmojiRow, offeredCells } from '../thread/ReactStrip';
import { useSavedReactions } from '../reactions';
import { canRenameThread } from '../data/actions/renameThread';
import { startThreadRename, useThreadRenameHost } from '../thread/threadRename';
import { useSharedAuthorName } from '../thread/authorNameContext';

/**
 * Copy a message, copy a thread (design record "inbox-copy-message", option
 * B, approved 2026-10-28). Each open message has a quiet ⋯ after Reply in its
 * head line (shown on hover, keyboard focus or while its menu is open, the
 * sidebar ⋯'s rule; always on a phone): Copy message, Copy link to message,
 * then Copy thread. A right-click on the head line opens the same menu (not
 * on a phone). The thread header's ⋯ holds Pin thread, Copy thread, Copy link and Copy
 * thread ID. Base UI carries the keys (arrows, Home/End, type-ahead, Escape
 * and Tab close, focus back to ⋯); no new shortcut. The look is the project
 * menu's (`.ib-pm`); on a phone, its bottom sheet with a title.
 */

export interface CopyMenuHost {
  thread: InboxThread;
  /** The thread's address, or one message's (`&msg=`): rowMenu.ts `threadLink`. */
  linkOf: (messageId?: string) => string;
  onToast?: (toast: Omit<InboxToastModel, 'id'>) => void;
  /** A phone: ⋯ always shown, the menu a sheet from the bottom edge, no right-click. */
  phone: boolean;
  /** Read the thread again (after New thread from this message's reply). */
  onChanged?: () => Promise<void> | void;
  /** Reactions on any agent message (approval "inbox-reactions-every-message"): the menu's emoji row and Reply. */
  react?: MessageReactApi;
}

/** The message as the toast and the menu's name say it: "Claude Code, 7:34 PM" (`short`: a long agent name cut, for the toast). */
function who(message: InboxMessageWire, short = false, shared: (message: InboxMessageWire) => string | null = () => null): string {
  const name = shared(message) ?? copyAuthor(message);
  return `${short ? shortAgentName(name) : name}, ${whenTime(message.created_at)}`;
}

function useCopies(host: () => CopyMenuHost) {
  // In a thread with more than one agent, the author as the thread names it ("Claude Code 2"; thread/authorNames.tsx).
  const shared = useSharedAuthorName();
  const say = (ok: boolean, lead: string, detail: string, speech?: string) =>
    host().onToast?.(ok ? { icon: 'check', lead, detail, ...(speech && speech !== `${lead}. ${detail}` ? { speech } : {}) } : { icon: 'warn', lead: "Couldn't copy" });
  const named = (lead: string, message: InboxMessageWire) => say(true, lead, who(message, true, shared), `${lead}. ${who(message, false, shared)}`);
  const subject = () => `“${host().thread.subject ?? '(no subject)'}”`;
  return {
    message: (message: InboxMessageWire) => void copyMarkdown(messageMarkdown(message)).then((ok) => (ok ? named('Message copied', message) : say(false, '', ''))),
    messageLink: (message: InboxMessageWire) => void copyTextToClipboard(host().linkOf(message.id)).then((ok) => (ok ? named('Link copied', message) : say(false, '', ''))),
    thread: () => {
      const { thread } = host();
      void copyMarkdown(threadMarkdown(thread)).then((ok) => say(ok, 'Thread copied', plural(thread.messages.length, 'message')));
    },
    threadLink: () => void copyTextToClipboard(host().linkOf()).then((ok) => say(ok, 'Link copied', subject())),
    threadId: () => void copyTextToClipboard(host().thread.thread_id).then((ok) => say(ok, 'Thread ID copied', subject())),
  };
}

/**
 * One message's menu items, the same in its ⋯ menu, a phone's sheet and the thread's shared right-click menu
 * (approval "inbox-reactions-every-message", item 5): an agent's message leads with the person's emoji ending in the
 * face (the full tray), then Reply and New thread from this message; then Copy message, Copy link to message, and
 * Copy thread.
 */
export function MessageMenuItems({ message, newest, takeBack, live, phone }: { message: InboxMessageWire; newest: { readonly current: CopyMenuHost }; takeBack: (() => void) | null; live: boolean; phone: boolean }) {
  const copies = useCopies(() => newest.current);
  const shared = useSharedAuthorName();
  const react = newest.current.react;
  const saved = useSavedReactions();
  const reacts = !!react && live && react.offered(message) && offeredCells(saved, react.plain()).length > 0;
  // A phone's message head has no Reply arrow (parts/headRow.css), so the person's own message offers it here too.
  const replies = !!react && live && (message.author.kind === 'agent' || (phone && !isInboxNote(message) && !message.ack_of));
  const newThread = live && newThreadFromMessageOffered(message);
  return (
    <>
      {/* The popup is named already (aria-label): the title is for the eye only, on a phone's sheet. */}
      <div className="ib-pm-title" aria-hidden="true">
        {shared(message) ?? copyAuthor(message)} · {whenTime(message.created_at)}
      </div>
      {reacts && (
        <>
          <MenuEmojiRow message={message} api={react!} phone={phone} />
          <Menu.Separator className="ib-pm-sep" />
        </>
      )}
      {(replies || newThread) && (
        <>
          {replies && (
            <Menu.Item className="ib-pmi" label="Reply" onClick={() => react!.reply(message)} data-reply-item="">
              <Icon name="reply" size={15} />
              Reply
            </Menu.Item>
          )}
          {newThread && (
            <Menu.Item className="ib-pmi" label={NEW_THREAD_FROM_MESSAGE_LABEL} disabled={newThreadFromMessageSending(message.id)} onClick={() => void askNewThreadFromMessage(message, newest.current)} data-new-thread-item="">
              <Icon name="moveOut" size={15} />
              {NEW_THREAD_FROM_MESSAGE_LABEL}
            </Menu.Item>
          )}
          <Menu.Separator className="ib-pm-sep" />
        </>
      )}
      {takeBack && (
        <>
          <Menu.Item className="ib-pmi" label={TAKE_BACK_LABEL} onClick={takeBack} data-take-back-item="">
            <Icon name="reply" size={15} />
            {TAKE_BACK_LABEL}
          </Menu.Item>
          <Menu.Separator className="ib-pm-sep" />
        </>
      )}
      <Menu.Item className="ib-pmi" label="Copy message" onClick={() => copies.message(message)} data-copy-item="message">
        <Icon name="copy" size={15} />
        Copy message
      </Menu.Item>
      <Menu.Item className="ib-pmi" label="Copy link to message" onClick={() => copies.messageLink(message)} data-copy-item="message-link">
        <Icon name="link" size={15} />
        Copy link to message
      </Menu.Item>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi" label="Copy thread" onClick={() => copies.thread()} data-copy-item="thread">
        <Icon name="stack" size={15} />
        Copy thread
      </Menu.Item>
    </>
  );
}

/**
 * The menus are drawn inside the window's root, so its styles (and theme) reach them. Found again after each render:
 * the element `ref` names can come later than the first one (a far message draws its ⋯ plain until it is armed), and
 * a menu drawn outside the root loses the root's styles (its icons come out as filled black shapes).
 */
function usePortal<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = ref.current?.closest<HTMLElement>('.pn-inbox');
    if (root) setPortal(root);
  });
  return { ref, portal };
}

/**
 * One open message's ⋯ (handed to `head` to place after Reply) and its menu, a sheet on a phone. A right-click
 * anywhere on the message, or a hold on a phone, opens the thread's one shared menu with the same items.
 */
export function MessageMenu(props: {
  phone: boolean;
  newest: { readonly current: CopyMenuHost };
  message: InboxMessageWire;
  head: (more: ReactElement) => ReactElement;
  takeBackOf?: () => (() => void) | null;
  /** The message can be replied to (Reply's own rule): an agent's message then offers New thread from this message. */
  live?: boolean;
}) {
  const { message, phone, newest } = props;
  const { ref: more, portal } = usePortal<HTMLButtonElement>();
  const [open, setOpen] = useState(false);
  const onTakeBack = open ? (props.takeBackOf?.() ?? null) : null;
  const arm = useMessageArm();
  const named = who(message, false, useSharedAuthorName());
  // Shift+F10 or the context-menu key on the message's head (approval "inbox-keyboard-keys-2026-11-07", item 6): its
  // ⋯ menu opens, focus on the first item, as a row's and a card's menus open by key.
  const menuPopup = useRef<HTMLDivElement>(null);
  const keyOpened = useRef(false);
  useEffect(() => {
    if (!open || !keyOpened.current) return;
    keyOpened.current = false;
    const frame = requestAnimationFrame(() => menuPopup.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const onHeadKey = (event: ReactKeyboardEvent) => {
    // A text field in the head keeps its keys (Shift+F10 there is the field's own menu).
    if (event.nativeEvent.isComposing || open || isEditableTarget(keyTarget(event.nativeEvent))) return;
    const menuKey = event.key === 'ContextMenu' || inboxThreadShortcuts.shortcuts.messageMenu.bindings.some((binding) => matchesShortcutBinding(event.nativeEvent, binding));
    if (!menuKey) return;
    event.preventDefault();
    event.stopPropagation();
    keyOpened.current = true;
    setOpen(true);
    // Windows sends the context-menu key's own `contextmenu` on keyup: that one event is not a second menu.
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      done();
    };
    const timer = setTimeout(() => done(), 1000);
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('contextmenu', swallow, true);
      window.removeEventListener('pointerdown', done, true);
    };
    window.addEventListener('contextmenu', swallow, true);
    window.addEventListener('pointerdown', done, true);
  };
  const items = <MessageMenuItems message={message} newest={newest} takeBack={onTakeBack} live={!!props.live} phone={phone} />;
  if (!arm.armed) {
    // Far from the view (messageArming.tsx): the same ⋯ and head line, with no menus behind them yet. A press (or the
    // menu key on the head) arms the message and opens its menu.
    const plain = (
      <button
        ref={more}
        type="button"
        className="ib-mut ib-mmore"
        aria-haspopup="menu"
        aria-expanded={false}
        aria-label={`More: ${named}`}
        data-phone={phone ? '' : undefined}
        data-message-more={message.id}
        data-tip="More"
        onClick={() => {
          setOpen(true);
          arm.arm();
        }}
      >
        <Icon name="dots" size={16} />
      </button>
    );
    const head = props.head(plain);
    if (phone) return head;
    return cloneElement(head as ReactElement<{ onKeyDown?: (event: ReactKeyboardEvent) => void }>, {
      onKeyDown: (event: ReactKeyboardEvent) => {
        onHeadKey(event);
        if (event.defaultPrevented) arm.arm();
      },
    });
  }
  const trigger = (
    <Menu.Root
      open={open}
      onOpenChange={(next, { reason, event }) => {
        // The second press of a double press does not close what the first one opened.
        if (!next && reason === 'trigger-press' && (event as MouseEvent).detail > 1) return;
        setOpen(next);
      }}
      modal={false}
    >
      <Tip content="More">
        <Menu.Trigger
          ref={more}
          className="ib-mut ib-mmore"
          aria-label={`More: ${named}`}
          data-open={open ? '' : undefined}
          data-phone={phone ? '' : undefined}
          data-message-more={message.id}
          data-tip="More"
        >
          <Icon name="dots" size={16} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup ref={menuPopup} className="ib-pm" aria-label={`Message from ${named}`} data-message-menu={message.id}>
            {items}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
  const head = props.head(trigger);
  if (phone) return head;
  // A right-click anywhere on the message is the thread's one shared menu (thread/MessageReactHost.tsx).
  return cloneElement(head as ReactElement<{ onKeyDown?: (event: ReactKeyboardEvent) => void }>, { onKeyDown: onHeadKey });
}


/** Snooze for a thread: its times (Later today … Pick a time) and, on a snoozed thread, Unsnooze. */
export interface ThreadSnoozeProps {
  snoozed: boolean;
  onPick: (until: string) => void;
  onUnsnooze: () => void;
  /** This thread's machine must update first: Snooze stays, says why and opens the update dialog. */
  blocked?: { name: string; onPress: () => void };
}

/**
 * A launched thread's items on top of ⋯ (UX screen 07): Copy attach command, Stop <agent>, and Delete session
 * (it asks first, in the thread). Each is absent where it cannot work. Open in Terminal is not here: it shows
 * on the run line, only when a session waits on Terminal or can't start.
 */
export interface ThreadMoreLaunch {
  name: string;
  copyAttach: (() => void) | null;
  stop: (() => void) | null;
  remove: (() => void) | null;
}

export function copyAttachCommand(command: string, onToast?: CopyMenuHost['onToast']): void {
  void copyTextToClipboard(command).then((ok) => onToast?.(ok
    ? { icon: 'check', lead: 'Copied', detail: 'the attach command' }
    : { icon: 'warn', lead: 'Not copied' }));
}

/**
 * The thread header's ⋯ More (approval "inbox-thread-header", 2026-11-02).
 *
 * A launched thread (`launch`) leads with its own group above all of these, on desktop and phone alike.
 *
 * It leads, on desktop and phone alike (the owner, 2026-11-11: the read and Snooze icons left the bar to give the title
 * its room), with every read action (`markRead`, and `markUnread`, which on a thread marked read is the way back to
 * the top; markRead.ts `canMarkUnread`), then Snooze, which swaps the menu in place for "‹ Snooze until" and its times (H opens it there:
 * `snoozeRequest`), and Unsnooze; then a divider, Pin thread in its own group (only when the Inbox keeps pins: `pin`
 * is absent on an older one), with Add to Priority or Remove from Priority after it, then Add tag (its tags swap in place; only when the Inbox keeps tags, approval "inbox-thread-tags"). Then Copy thread, then Copy link and Copy thread ID, then, in its own group, Archive thread (Unarchive thread on an
 * archived one; the owner, 2026-11-01: move it into the ⋯). None has a key. Request guided review (`requestGuide`)
 * has its own group above Archive, on desktop and in the phone sheet alike, only where the thread offers it. Hide
 * message rail (Show message rail while hidden; parts/TickRailMenu.tsx) has its own group right above Archive, on a
 * computer, only on a thread whose rail has ticks to show. On a phone whose bar gave the thread pane's header button
 * away for room (headFit.ts `pane`), "Work and decisions" comes before the read actions (threadPane/PaneMenuItem.tsx),
 * and "Only questions" after it when the bar gave the questions switch away too (`questions`, thread/QuestionsOnlyMenuItem.tsx).
 */
export function ThreadMore(
  props: CopyMenuHost & {
    pin?: { pinned: boolean; onToggle: () => void };
    /** Its Priority item (priority.ts `PRIORITY_ITEMS`); absent where the thread offers none. */
    priority?: { label: string; icon: IconName; onToggle: () => void };
    /** Mark read (E), offered while something here waits on the person. */
    markRead?: () => void;
    canMarkRead?: boolean;
    markUnread?: () => void;
    archive?: { archived: boolean; onToggle: () => void };
    snooze?: ThreadSnoozeProps;
    /** H (Thread.tsx): each new request opens the menu at Snooze's times. */
    snoozeRequest?: number;
    /** Request guided review (guideRequest.ts): its own group above Archive, only where the thread offers it. */
    requestGuide?: () => void;
    /** Add a pull request to the thread (approval "inbox-pr-binding"): opens the PRs card on its Add field. */
    addPull?: () => void;
    /**
     * Post decisions (step 2): Export decisions' "Post on a pull request" group, one row per PR on the thread; with
     * none, its Add a pull request… opens the PRs card and posts on the PR once it is added (`addPullThenPost`).
     * Absent where the thread's PRs can't be changed (another machine's thread).
     */
    postDecisions?: { post: (ref: string) => void; addPullThenPost: () => void };
    launch?: ThreadMoreLaunch | null;
    attachCommands?: readonly ThreadAttachCommand[];
    /** Details (parts/ThreadDetails.tsx): what the thread's top no longer says, one press away above Archive. */
    details?: ThreadDetailsProps;
    /** Search this thread: the bar has no button for it. */
    find?: () => void;
    /** The coordinator keeps space for the active tab and its neighbors. */
    chatActions?: {
      steps?: WorkerSteps;
      artifacts: { label: string; open: () => void } | null;
    };
  },
) {
  const { thread, phone, pin, priority, markUnread, archive, snooze, snoozeRequest = 0, requestGuide, addPull, postDecisions, launch } = props;
  const markRead = (useContext(PaneCanMarkRead) ?? props.canMarkRead ?? true) ? props.markRead : undefined;
  const markReadKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'markRead' });
  const snoozeKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'snooze' });
  const copies = useCopies(() => props);
  const { ref, portal } = usePortal<HTMLButtonElement>();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<SnoozeView | null>(null);
  const [attachView, setAttachView] = useState(false);
  const attachCommands = props.attachCommands ?? [];
  const chooseAttach = attachCommands.length > 1;
  const copyAttach = attachCommands.length === 1 ? () => copyAttachCommand(attachCommands[0]!.command, props.onToast) : launch?.copyAttach;
  // Ship (approval "inbox-ship-mode", item 7): while the thread's pull request ships, Ship log and Stop shipping lead.
  const ship = useThreadShipMenu(thread, phone, ref.current, props.onToast);
  // Add tag's list, swapped in as Snooze's times are (approval "inbox-thread-tags").
  const [tagView, setTagView] = useState(false);
  const tags = useThreadTags();
  const tagging = !!tags?.can(thread.thread_id);
  // Only a new request opens it: the menu mounting again (J/K into a thread) keeps it shut.
  const seenRequest = useRef(snoozeRequest);
  useEffect(() => {
    if (snoozeRequest === seenRequest.current) return;
    seenRequest.current = snoozeRequest;
    if (!snooze || snooze.blocked) return;
    setView('times');
    setOpen(true);
  }, [snoozeRequest, snooze]);
  // A phone's "‹ Export decisions" sub-view (the sheet swaps in place, as Snooze's times do).
  const [exportView, setExportView] = useState(false);
  const exportOffered = threadHasQuestionCards(thread);
  const exportBack = useRef(false);
  // The thread's PRs for the Post group: read while the menu is open (the PR button keeps them current otherwise).
  const { answer: pullsAnswer } = useThreadPulls(thread.thread_id, open && exportOffered && !!postDecisions);
  // Only the PRs decisions can post on (a Bitbucket PR is refused by the server, so it gets no row).
  const linked = pullsAnswer ? pullsAnswer.pulls.filter(canPostDecisionsOn) : null;
  // Where to post (config.json `inboxDecisionsPostTo`): read when the menu opens, saved on a pick.
  const [postTo, pickPostTo] = useDecisionsPostTo(open && exportOffered && !!postDecisions);
  // Back from the times: focus goes to Snooze again, not to the item now at its old index.
  const backed = useRef(false);
  const tagBack = useRef(false);
  const attachBack = useRef(false);
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (view !== null || exportView || tagView || attachView || !backed.current) return;
    backed.current = false;
    const item = attachBack.current ? '[data-launch-item="attach"]' : exportBack.current ? '[data-thread-export-item]' : tagBack.current ? '[data-add-tag-item]' : '[data-thread-snooze-item]';
    attachBack.current = false;
    exportBack.current = false;
    tagBack.current = false;
    return focusAfterSwap(() => popup.current?.querySelector<HTMLElement>(item));
  }, [view, exportView, tagView, attachView]);
  useLayoutEffect(() => {
    if (!attachView) return;
    return focusAfterSwap(() => popup.current?.querySelector<HTMLElement>('[data-attach-session]'));
  }, [attachView]);
  useLayoutEffect(() => {
    if (!exportView) return;
    return focusAfterSwap(() => popup.current?.querySelector<HTMLElement>('[data-decision-export]'));
  }, [exportView]);
  // Export decisions (the owner, 2026-11-10): beside Add a pull request…, on every thread with question cards, linked PR
  // or not. Its submenu (and the phone's sub-view) is `downloads`: plain links the server answers as attachments (no
  // dialog), named by the server; then "Post on a pull request", one row per PR on the thread (one click posts, or
  // updates the comment posted before; the toast says which), or with none Add a pull request…, which posts once added.
  const postGroup = postDecisions && (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <PostOnPullGroup pulls={linked} post={postDecisions.post} addPullThenPost={postDecisions.addPullThenPost} postTo={postTo} onPostTo={pickPostTo} />
    </>
  );
  const downloads = (
    <>
      <Menu.Item className="ib-pmi" label="Download as Markdown" render={<a href={decisionExportUrl(thread.thread_id, 'md')} download="" />} data-decision-export="md">
        <Icon name="doc" size={15} />
        Download as Markdown
      </Menu.Item>
      <Menu.Item className="ib-pmi" label="Download as HTML" render={<a href={decisionExportUrl(thread.thread_id, 'html')} download="" />} data-decision-export="html">
        <Icon name="code" size={15} />
        Download as HTML
      </Menu.Item>
      {postGroup}
    </>
  );
  const exportItem = !exportOffered ? null : phone ? (
    <Menu.Item className="ib-pmi" label="Export decisions" closeOnClick={false} onClick={() => setExportView(true)} data-thread-export-item="">
      <Icon name="download" size={15} />
      Export decisions
      <span className="ib-zsub">
        <Icon name="chevR" size={13} />
      </span>
    </Menu.Item>
  ) : (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger className="ib-pmi" label="Export decisions" data-thread-export-item="">
        <Icon name="download" size={15} />
        Export decisions
        <span className="ib-zsub">
          <Icon name="chevR" size={13} />
        </span>
      </Menu.SubmenuTrigger>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" side="left" align="start" sideOffset={2}>
          <Menu.Popup className="ib-pm" aria-label="Export decisions" data-thread-export-menu="">
            {downloads}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
  const readItems = (
    <>
      {markRead && (
        <Menu.Item className="ib-pmi" label="Mark read" onClick={markRead} aria-keyshortcuts={phone ? undefined : markReadKeys} data-thread-read-item="">
          <Icon name="mailOpen" size={15} />
          Mark read
        </Menu.Item>
      )}
      {markUnread && (
        <Menu.Item className="ib-pmi" label="Mark unread" onClick={markUnread} data-thread-unread-item="">
          <Icon name="mail" size={15} />
          Mark unread
        </Menu.Item>
      )}
    </>
  );
  const unsnoozeItem = snooze?.snoozed && (
    <Menu.Item className="ib-pmi" label="Unsnooze" onClick={snooze.onUnsnooze} data-thread-unsnooze-item="">
      <Icon name="inbox" size={15} />
      Unsnooze
    </Menu.Item>
  );
  const pinItem = pin && (
    <Menu.Item className="ib-pmi" label={pin.pinned ? 'Unstar thread' : 'Star thread'} onClick={pin.onToggle} data-thread-pin-item="">
      <Icon name="star" size={15} className={pin.pinned ? 'ib-star-on' : undefined} />
      {pin.pinned ? 'Unstar thread' : 'Star thread'}
    </Menu.Item>
  );
  const priorityItem = priority && (
    <Menu.Item className="ib-pmi" label={priority.label} onClick={priority.onToggle} data-thread-priority-item="">
      <Icon name={priority.icon} size={15} />
      {priority.label}
    </Menu.Item>
  );
  const leadItems = !!(markRead || markUnread || snooze);
  const lead = (
    <>
      {readItems}
      {snooze?.blocked && (
        <Menu.Item className="ib-pmi" label={`Snooze: update ${snooze.blocked.name} first`} onClick={snooze.blocked.onPress} data-thread-snooze-item="" data-snooze-blocked="">
          <Icon name="clock" size={15} />
          Snooze
          <span className="ib-zsub ib-zneeds">Update {snooze.blocked.name}</span>
        </Menu.Item>
      )}
      {snooze && !snooze.blocked && (
        <Menu.Item className="ib-pmi" label="Snooze" closeOnClick={false} onClick={() => setView('times')} aria-keyshortcuts={phone ? undefined : snoozeKeys} data-thread-snooze-item="">
          <Icon name="clock" size={15} />
          Snooze
          <span className="ib-zsub">
            <Icon name="chevR" size={13} />
          </span>
        </Menu.Item>
      )}
      {unsnoozeItem}
      {leadItems && (pin || priority || tagging) && <Menu.Separator className="ib-pm-sep" />}
      {pinItem}
      {priorityItem}
      <AddTagItem threadId={thread.thread_id} onOpen={() => setTagView(true)} />
    </>
  );
  // Whether anything leads the menu (the divider before Copy thread).
  const leads = leadItems || !!pin || !!priority || tagging;
  // Rename… (thread/ThreadNameField.tsx): the bar's title becomes a field, which takes focus as the menu closes.
  const toField = useRef(false);
  const rename = () => {
    toField.current = true;
    startThreadRename(thread.thread_id);
  };
  // A refused save's toast and the read after a save are this pane's, whichever menu asked (the row's too).
  useThreadRenameHost(thread.thread_id, { onToast: props.onToast, onSaved: () => void props.onChanged?.() });
  // A coordinator's chat: its name is the coordinator's (its header, the sidebar, the reply box).
  const renameLabel = useIsCoordinatorChat(thread.thread_id) ? 'Rename coordinator…' : 'Rename thread…';
  return (
    <Menu.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) toField.current = false;
        setOpen(next);
        if (!next) {
          setView(null);
          setExportView(false);
          setTagView(false);
          setAttachView(false);
        }
      }}
    >
      <Tip content="More">
        <Menu.Trigger ref={ref} className="ib-iconbtn ib-tmore" aria-label="More" data-thread-more="" data-snooze-key={!phone && snooze && !snooze.blocked ? '' : undefined}>
          <Icon name="dots" size={18} />
        </Menu.Trigger>
      </Tip>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup ref={popup} className="ib-pm" aria-label={thread.subject ?? 'Thread'} data-thread-menu="" data-thread-snooze-menu={view ? '' : undefined} finalFocus={() => !toField.current}>
            {view && snooze ? (
              <>
                {/* A phone's sheet keeps its title over the times (the approved phone sheet). */}
                {phone && (
                  <div className="ib-pm-title" dir="auto" aria-hidden="true">
                    {thread.subject ?? '(no subject)'}
                  </div>
                )}
                <SnoozeTimes
                  view={view}
                  onView={setView}
                  onBack={() => {
                    backed.current = true;
                    setView(null);
                  }}
                  onPick={snooze.onPick}
                  onClose={() => setOpen(false)}
                />
              </>
            ) : tagView && tagging ? (
              <>
                {phone && (
                  <div className="ib-pm-title" dir="auto" aria-hidden="true">
                    {thread.subject ?? '(no subject)'}
                  </div>
                )}
                <AddTagList
                  threadId={thread.thread_id}
                  onBack={() => {
                    backed.current = true;
                    tagBack.current = true;
                    setTagView(false);
                  }}
                />
              </>
            ) : attachView && chooseAttach ? (
              <PhoneMenuSheet phone={phone} title={thread.subject ?? '(no subject)'} onClose={() => { setOpen(false); setAttachView(false); }}>
                <Menu.Item className="ib-pmi ib-zb" label="Copy attach command" closeOnClick={false} onClick={() => {
                  backed.current = true;
                  attachBack.current = true;
                  setAttachView(false);
                }} data-attach-back="">
                  <Icon name="chevL" size={14} />
                  Copy attach command
                </Menu.Item>
                {attachCommands.map(({ agent, session, command }) => (
                  <Menu.Item key={command} className="ib-pmi" label={`${agent} · ${session}`} aria-label={`${agent} · ${session}`} onClick={() => copyAttachCommand(command, props.onToast)} data-attach-session="">
                    <Icon name="copy" size={15} />
                    {agent}
                    <span className="ib-zsub" title={session}>{session.length > 16 ? `${session.slice(0, 8)}…${session.slice(-4)}` : session}</span>
                  </Menu.Item>
                ))}
              </PhoneMenuSheet>
            ) : exportView && exportOffered ? (
              <>
                <div className="ib-pm-title" dir="auto" aria-hidden="true">
                  {thread.subject ?? '(no subject)'}
                </div>
                <Menu.Item
                  className="ib-pmi ib-zb"
                  label="Export decisions"
                  closeOnClick={false}
                  onClick={() => {
                    backed.current = true;
                    exportBack.current = true;
                    setExportView(false);
                  }}
                  data-decision-export-back=""
                >
                  <Icon name="chevL" size={14} />
                  Export decisions
                </Menu.Item>
                {downloads}
              </>
            ) : (
              // A phone: its rows outgrow a short screen, so a sheet with a head that stays and a way out (PhoneMenuSheet).
              <PhoneMenuSheet phone={phone} title={thread.subject ?? '(no subject)'} onClose={() => { setOpen(false); setView(null); setExportView(false); setTagView(false); }}>
                <WorkerMenuItems trigger={ref} steps={props.chatActions?.steps} />
                {ship.items}
                {(chooseAttach || copyAttach || launch?.stop || launch?.remove) && (
                  <>
                    {(chooseAttach || copyAttach) && (
                      <Menu.Item className="ib-pmi" label="Copy attach command" closeOnClick={!chooseAttach} onClick={chooseAttach ? () => setAttachView(true) : copyAttach ?? undefined} data-launch-item="attach">
                        <Icon name="copy" size={15} />
                        Copy attach command
                        {chooseAttach && <span className="ib-zsub"><Icon name="chevR" size={13} /></span>}
                      </Menu.Item>
                    )}
                    {launch?.stop && (
                      <Menu.Item className="ib-pmi" label={`Stop ${launch.name}`} onClick={launch.stop} data-launch-item="stop">
                        <Icon name="xCircle" size={15} />
                        Stop {launch.name}
                      </Menu.Item>
                    )}
                    {launch?.remove && (
                      <Menu.Item className="ib-pmi" label={`Delete ${launch.name} session…`} onClick={launch.remove} data-launch-item="delete">
                        <Icon name="x" size={15} />
                        Delete {launch.name} session…
                      </Menu.Item>
                    )}
                    <Menu.Separator className="ib-pm-sep" />
                  </>
                )}
                <PaneMenuItems />
                {props.chatActions?.artifacts && (
                  <Menu.Item className="ib-pmi" label={props.chatActions.artifacts.label} onClick={props.chatActions.artifacts.open}>
                    <Icon name="artifacts" size={15} />{props.chatActions.artifacts.label}
                  </Menu.Item>
                )}
                {phone && <PaneMenuItem trigger={ref} />}
                {phone && <QuestionsOnlyMenuItem trigger={ref} />}
                {lead}
                {leads && <Menu.Separator className="ib-pm-sep" />}
                {props.find && (
                  <Menu.Item className="ib-pmi" label="Search this thread" onClick={() => { toField.current = true; props.find?.(); }} data-thread-find-item="">
                    <Icon name="search" size={15} />
                    Search this thread
                  </Menu.Item>
                )}
                {canRenameThread(thread.thread_id) && (
                  <Menu.Item className="ib-pmi" label={renameLabel} onClick={rename} data-thread-rename-item="">
                    <Icon name="pen" size={15} />
                    {renameLabel}
                  </Menu.Item>
                )}
                <Menu.Item className="ib-pmi" label="Copy thread" onClick={() => copies.thread()} data-copy-item="thread">
                  <Icon name="stack" size={15} />
                  Copy thread
                </Menu.Item>
                <Menu.Separator className="ib-pm-sep" />
                <Menu.Item className="ib-pmi" label="Copy link" onClick={() => copies.threadLink()} data-copy-item="thread-link">
                  <Icon name="link" size={15} />
                  Copy link
                </Menu.Item>
                <Menu.Item className="ib-pmi" label="Copy thread ID" onClick={() => copies.threadId()} data-copy-item="thread-id">
                  <Icon name="hash" size={15} />
                  Copy thread ID
                </Menu.Item>
                {(addPull || exportItem) && (
                  <>
                    <Menu.Separator className="ib-pm-sep" />
                    {addPull && (
                      <Menu.Item className="ib-pmi" label="Add a pull request" onClick={addPull} data-thread-add-pull-item="">
                        <Icon name="link" size={15} />
                        Add a pull request…
                      </Menu.Item>
                    )}
                    {exportItem}
                  </>
                )}
                {requestGuide && (
                  <>
                    <Menu.Separator className="ib-pm-sep" />
                    <Menu.Item className="ib-pmi" label="Request guided review" onClick={requestGuide} data-thread-guide-request-item="">
                      <Icon name="book" size={15} />
                      Request guided review
                    </Menu.Item>
                  </>
                )}
                {!phone && <TickRailMenuItem threadId={thread.thread_id} />}
                <CoordinatorMenuItem thread={thread} />
                {props.details && <ThreadDetailsItem {...props.details} />}
                {archive && (
                  <>
                    <Menu.Separator className="ib-pm-sep" />
                    <Menu.Item
                      className="ib-pmi"
                      label={archive.archived ? 'Unarchive thread' : 'Archive thread'}
                      onClick={archive.onToggle}
                      data-thread-archive-item=""
                    >
                      <Icon name="archive" size={15} />
                      {archive.archived ? 'Unarchive thread' : 'Archive thread'}
                    </Menu.Item>
                  </>
                )}
              </PhoneMenuSheet>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
      {ship.log}
    </Menu.Root>
  );
}
