/**
 * The author's name on an open message's head, in a thread with more than one agent, as a quiet button that opens
 * the agent's menu (thread/authorNames.tsx `menuOf`): the sidebar agent row's menu and its words (New message…,
 * Rename…; agents/AgentsSection.tsx), a sheet from the foot on a phone, as the "to" list's row menu
 * (RecipientRowMenu.tsx) is. Rename… turns the name into the "to" list's field (thread/recipientRename.tsx, the sidebar's
 * field and save), so every message of the session shows the new name as soon as it is kept. Enter, Space or ↓ opens
 * it with its first row highlighted (↑: its last); Escape closes it with focus back on the name; the field closing
 * with Enter or Escape gives focus back too.
 *
 * One menu for the whole thread (`ThreadAuthorMenu`, drawn once by the pane), opened at the pressed name: each head
 * draws a plain button, so a thread of hundreds of messages holds one menu, not one per message
 * (tests/e2e/inbox-heavy-thread-budget.spec.ts).
 *
 * Not drawn for the person's messages, a script's posts, or a session the menu could do nothing for: their name stays
 * plain text.
 */
import { useEffect, useId, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Menu } from '@base-ui/react/menu';
import { REPLY_BOX_WORDS } from '@plannotator/ui/components/inbox-thread/reply';
import { AGENT_NEW_MESSAGE_LABEL } from '../agents/agentNewMessage';
import { ROW_LABEL_MAX } from '../components/RowAgents';
import { Icon } from '../icons';
import { shortLabel } from '../sessionLabels';
import type { AuthorMenu, AuthorMenuActs } from '../thread/authorNames';
import type { MessageActsRef } from './messageActs';

/** The "to" list's word for it, the sidebar's too. */
const RENAME_LABEL = REPLY_BOX_WORDS.recipientRename;

/** Where the thread's one menu is open: the head that pressed it (`head`, its `useId`) and what it shows. */
interface MenuAt {
  head: string;
  menu: AuthorMenu;
  name: string;
  phone: boolean;
  button: HTMLButtonElement;
  /** Opened from the keyboard: the row it starts on, as Base UI's own trigger does. Null: a pointer. */
  from: 'first' | 'last' | null;
  /** Rename… or New message… picked: the closing menu leaves focus to the field or the message box. */
  away: boolean;
}

interface MenuState {
  at: MenuAt | null;
  open: boolean;
  /** The head whose name is the rename field. */
  renaming: string | null;
}

/** The thread's one name menu: which head opened it, and which head is renaming. A head reads only its own part. */
export function createAuthorMenuStore() {
  let state: MenuState = { at: null, open: false, renaming: null };
  const listeners = new Set<() => void>();
  const set = (next: Partial<MenuState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => state,
    headState: (head: string): 'open' | 'renaming' | null => (state.renaming === head ? 'renaming' : state.open && state.at?.head === head ? 'open' : null),
    open: (at: Omit<MenuAt, 'away'>) => set({ at: { ...at, away: false }, open: true }),
    close: () => state.open && set({ open: false }),
    rename: (head: string) => set({ open: false, renaming: head }),
    renamed: (head: string) => state.renaming === head && set({ renaming: null }),
    /** A head gone (folded, scrolled away): its menu or field goes with it. */
    forget: (head: string) => {
      if (state.renaming === head) set({ renaming: null });
      if (state.open && state.at?.head === head) set({ open: false });
    },
  };
}
export type AuthorMenuStore = ReturnType<typeof createAuthorMenuStore>;

function AuthorNameButton({ menu, name, quiet, said, phone, acts }: { menu: AuthorMenu; name: string; quiet: string | null; said: string; phone: boolean; acts: MessageActsRef }) {
  const head = useId();
  const store = acts.current.authorMenu!.store;
  const state = useSyncExternalStore(store.subscribe, () => store.headState(head), () => null);
  const button = useRef<HTMLButtonElement>(null);
  // Enter or Space pressed: the click that follows opened from the keyboard.
  const keyed = useRef(false);
  const back = useRef(false);
  useEffect(() => () => store.forget(head), [store, head]);
  useEffect(() => {
    if (state === 'renaming' || !back.current) return;
    back.current = false;
    button.current?.focus();
  }, [state]);
  const field = state === 'renaming' ? acts.current.authorMenu?.rename?.field({ row: menu.row, name: menu.fieldName, done: (refocus) => ((back.current = refocus), store.renamed(head)) }) : null;
  if (field) return <span className="ib-who-field">{field}</span>;
  const open = state === 'open';
  const show = (el: HTMLButtonElement, from: MenuAt['from']) => store.open({ head, menu, name, phone, button: el, from });
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    keyed.current = event.key === 'Enter' || event.key === ' ';
    if (open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    show(event.currentTarget, event.key === 'ArrowDown' ? 'first' : 'last');
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ib-who-btn ib-fl-agent"
        aria-label={said}
        aria-haspopup="menu"
        aria-expanded={open}
        data-popup-open={open ? '' : undefined}
        data-author-name={menu.session}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          const from = keyed.current ? 'first' : null;
          keyed.current = false;
          if (open) store.close();
          else show(event.currentTarget, from);
        }}
      >
        <bdi>{name}</bdi>
      </button>
      {quiet && (
        <span className="ib-fl-lbl" aria-hidden="true">
          <span className="ib-fl-lsep">{' · '}</span>
          <bdi data-author-label="">{shortLabel(quiet, ROW_LABEL_MAX)}</bdi>
        </span>
      )}
    </>
  );
}

/**
 * The thread's one name menu, at the name that opened it (thread/authorNames.tsx `AuthorNamesProvider` draws it once).
 * `acts`: the pane's newest handlers and the store the heads share.
 */
export function ThreadAuthorMenu({ acts }: { acts: AuthorMenuActs }) {
  const { store } = acts;
  const { at, open } = useSyncExternalStore(store.subscribe, store.get, store.get);
  const popup = useRef<HTMLDivElement>(null);
  const act = (what: 'message' | 'rename') => {
    if (!at) return;
    at.away = true;
    if (what === 'rename') return store.rename(at.head);
    store.close();
    acts.message?.(at.menu.session, at.button);
  };
  // A keyboard open starts on a row (focusing it highlights it); a pointer open on the menu itself, as before.
  const initialFocus = {
    initialFocus: () => {
      const rows = popup.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
      return (at?.from && rows?.length ? rows[at.from === 'first' ? 0 : rows.length - 1] : null) ?? true;
    },
  };
  const menu = at?.menu;
  return (
    <Menu.Root
      open={open && !!at}
      onOpenChange={(next, details) => {
        if (next || !at) return;
        // A press on the open name itself: its own click closes the menu.
        const target = details.event?.target;
        if (details.reason === 'outside-press' && target instanceof Node && at.button.contains(target)) return;
        store.close();
      }}
      modal={false}
    >
      {at && menu && (
        <Menu.Portal container={at.button.closest<HTMLElement>('.pn-inbox') ?? undefined}>
          {at.phone && <Menu.Backdrop className="ib-pm-scrim" />}
          <Menu.Positioner className="ib-pm-pos" anchor={at.button} side="bottom" align="start" sideOffset={4} data-phone={at.phone ? '' : undefined}>
            <Menu.Popup ref={popup} {...initialFocus} className="ib-pm" aria-label={at.name} data-author-menu={menu.session} finalFocus={() => (at.away ? false : at.button)}>
              {/* The popup is named already (aria-label): the title is for the eye only, as the sidebar's. */}
              <div className="ib-pm-title" dir="auto" aria-hidden="true">
                {at.name}
              </div>
              {menu.message && (
                <Menu.Item className="ib-pmi" label={AGENT_NEW_MESSAGE_LABEL} onClick={() => act('message')} data-agent-action="message">
                  <Icon name="compose" size={15} />
                  {AGENT_NEW_MESSAGE_LABEL}
                </Menu.Item>
              )}
              {menu.rename && (
                <Menu.Item className="ib-pmi" label={RENAME_LABEL} onClick={() => act('rename')} data-agent-action="rename">
                  <Icon name="pen" size={15} />
                  {RENAME_LABEL}
                </Menu.Item>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      )}
    </Menu.Root>
  );
}

/**
 * The open head's name with its menu: a span, so it can be a Tip's trigger, holding the button and the quiet part
 * after it (the session's label, else its model; parts/AuthorName.tsx's look). Never hidden from a screen reader: the
 * button is focusable, and says the whole name (`said`).
 */
export function authorMenuName({ named, ...props }: { menu: AuthorMenu; name: string; named: boolean; quiet: string | null; said: string; phone: boolean; acts: MessageActsRef }) {
  return (
    <span className="ib-fl-nm ib-who" data-session-label={props.quiet ? '' : undefined} data-session-name={named ? '' : undefined} data-author-named="">
      <AuthorNameButton {...props} />
    </span>
  );
}
