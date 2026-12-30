/**
 * The "?" on the sidebar's Settings row and its one menu (the owner's pick, 2026-11-30, option A "Settings keeps its
 * word, ? takes the keyboard's place"; the sketch in the ops notes, not in this repo). The row reads Settings, "?",
 * then light/dark, so light/dark stays one click away. The menu, in this order:
 *   What's new (the release at the right) · Keyboard shortcuts (its key) · Take the tour · Docs
 *   ── Feedback · Common questions
 *   ── Connect agent, the sidebar pill's copy as a plain row (always: the sidebar's pill turns itself off; not in code review only)
 *   ── Plannotator <version>
 * Each row opens what it opened before it moved here: the What's new page, the shortcut map, the onboarding tour, the
 * Feedback dialog on its Message or Common questions tab. Docs opens the docs site in a new tab. On a phone the menu is
 * the Inbox's bottom sheet ("Help" at its head) and leaves out Keyboard shortcuts, as the phone had no keyboard button.
 *
 * While the "What's new in X" notice above the row shows (this run updated, its notes not looked at yet), the sidebar
 * toggle's 7 px dot is on "?" and on the What's new row; all three go once that release's What's new page has been looked
 * at, from anywhere (whatsNewSeen.ts: kept by the Inbox, so they go in every window of it, the phone's too, and stay gone
 * after a reload; a newer release brings them back). The row's name never claims the notes are unread. No shortcut opens the menu (the
 * owner's rule for the Inbox); `?` still opens the shortcut map, whether or not the menu is shown. The product's menu
 * (`.ib-pm`, Base UI): the arrows, Home/End and type-ahead move in it, Enter or Space picks, Escape and Tab close it
 * and focus goes back to "?".
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { Tip } from './Tip';
import { NewInboxHelpItem } from '../inboxes/InboxHead';
import { ShortcutHint, useShortcutAria } from '../shortcuts/hint';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { INBOX_DOCS_URL } from '../docsLink';
import { ConnectAgentMenuItem, ConnectLive, useConnectCopy } from '../parts/ConnectAgentPill';

export type HelpFeedbackTab = 'message' | 'questions';

const STABLE = /^\d+\.\d+\.\d+$/;

/**
 * The menu's left edge, from "?"'s: the menu's 6 px padding and a row's 10 px (helpMenu.css) less the 5 px from "?"'s
 * edge to its 16 px glyph (inbox.css `.ib-keys-tg`), so the rows' icons stand in line with the "?" glyph.
 */
const HELP_MENU_ALIGN_OFFSET = -11;

/**
 * The release the menu's What's new opens: the one this run updated to, else the running one. None for a development
 * build that did not just update (it has no notes to name, as Settings → About's own What's new link).
 */
export function whatsNewRelease(updated: string | null | undefined, version: string | undefined): string | null {
  if (updated) return updated;
  return version && STABLE.test(version) ? version : null;
}

export interface HelpMenuProps {
  phone: boolean;
  /** This Inbox's version, on the menu's last line ("Plannotator 0.29.8"). */
  version: string;
  /** The release What's new opens (this run's update, else the running release); null: no row (a development build, or before the settings read). */
  whatsNew: string | null;
  /** The "What's new in X" notice shows (this run updated) and its notes were not looked at yet: the dot. */
  unread: boolean;
  onWhatsNew: (version: string) => void;
  /** The shortcut map. Absent (a phone, the tour's sidebar): no row. */
  onShortcuts?: () => void;
  /** The onboarding tour. Absent (no tour on this Inbox, or the tour is on now): no row. */
  onTour?: () => void;
  onFeedback: (tab: HelpFeedbackTab) => void;
  /**
   * The Connect agent row (the sidebar pill's copy), in its own section after Common questions: always, the pill shown or turned
   * off, phone included. `mcpCommand` is `GET /api/inbox/settings` `mcp_command` (null until the settings load).
   * Absent: no section (code review only and the tour's sidebar, which never draw the pill).
   */
  connect?: { mcpCommand: readonly string[] | null };
}

export function HelpMenu({ phone, version, whatsNew, unread, onWhatsNew, onShortcuts, onTour, onFeedback, connect }: HelpMenuProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  // Drawn inside the window's root, so its styles and theme reach the menu.
  useLayoutEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const mapKeys = useShortcutAria({ scope: inboxAppShortcuts, action: 'openMap' });
  const dot = unread && whatsNew !== null;
  // A dialog (Feedback, the shortcut map: Updates.tsx `Modal`) gives focus back to what had it when it opened. Opened
  // from the row at once, that is the row, gone when the menu closes. So on a computer the dialog opens once the menu
  // has finished closing, with focus put on "?" first (the menu, still open, would take it back), and closing the
  // dialog lands there. A phone's sheet closes with the pick (no "?" to come back to): at once, as the Feedback row did.
  // Opening the menu again drops a pick still waiting (reopened before its close ended): it never opens on a later close.
  // What's new and Take the tour run at once: what they open keeps the focus it takes once drawn (Base UI puts focus
  // back on "?" as the menu closes only when it is still in the menu or on the page's body).
  const pending = useRef<(() => void) | null>(null);
  const opened = (open: boolean) => {
    if (open) pending.current = null;
  };
  const fromHelp = (open: () => void) => () => {
    if (phone) open();
    else pending.current = open;
  };
  const closed = (open: boolean) => {
    if (open) return;
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    trigger.current?.focus();
    next();
  };
  const shortcuts = !phone && onShortcuts;
  const button = (
    <Menu.Trigger ref={trigger} className="ib-keys-tg ib-help-tg" aria-label={dot ? `Help, what's new in ${whatsNew}` : 'Help'} data-help-button="" data-unread={dot ? '' : undefined}>
      <Icon name="question" />
      {dot && <span className="ib-help-dot" aria-hidden="true" data-help-dot="" />}
    </Menu.Trigger>
  );
  return (
    <Menu.Root modal={phone} onOpenChange={opened} onOpenChangeComplete={closed}>
      {phone ? button : <Tip content="Help">{button}</Tip>}
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner
          className="ib-pm-pos"
          // Above "?" and out to its right, over the list (the owner, 2026-11-30: "float out to the right"), its icons
          // in line with the "?" glyph. Base UI flips it to end at "?" only when the window has no room on the right,
          // then shifts it so it keeps the 8 px gap to every window edge. A phone's sheet ignores all this (inbox.css).
          side="top"
          align="start"
          sideOffset={6}
          alignOffset={HELP_MENU_ALIGN_OFFSET}
          collisionPadding={8}
          data-phone={phone ? '' : undefined}
        >
          <HelpMenuPopup
            version={version}
            whatsNew={whatsNew}
            dot={dot}
            mapKeys={mapKeys}
            onWhatsNew={onWhatsNew}
            onShortcuts={shortcuts ? fromHelp(shortcuts) : undefined}
            onTour={onTour}
            onFeedback={(tab) => fromHelp(() => onFeedback(tab))()}
            connect={connect}
            run={fromHelp}
          />
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

interface HelpMenuPopupProps {
  version: string;
  whatsNew: string | null;
  dot: boolean;
  mapKeys: string | undefined;
  onWhatsNew: (version: string) => void;
  onShortcuts?: () => void;
  onTour?: () => void;
  onFeedback: (tab: HelpFeedbackTab) => void;
  connect?: { mcpCommand: readonly string[] | null };
  run: (open: () => void) => () => void;
}

/**
 * The menu and the Connect agent row's live region, beside it (ARIA allows no status inside a `menu`). The row's copy
 * lives here, not in `HelpMenu` (which stays mounted while the menu is closed): this unmounts with the menu, so closing
 * it ends a "Copied" or "Couldn't copy" and its words, and the menu always reopens on "Connect agent".
 */
function HelpMenuPopup({ version, whatsNew, dot, mapKeys, onWhatsNew, onShortcuts, onTour, onFeedback, connect, run }: HelpMenuPopupProps) {
  const connectCopy = useConnectCopy(connect?.mcpCommand ?? null);
  return (
    <>
      <Menu.Popup className="ib-pm ib-help-menu" aria-label="Help" data-help-menu="">
        <div className="ib-pm-title" aria-hidden="true">
          Help
        </div>
        {whatsNew !== null && (
          <Menu.Item className="ib-pmi" label="What's new" aria-label={`What's new in ${whatsNew}`} onClick={() => onWhatsNew(whatsNew)} data-help-item="whats-new">
            <Icon name="book" />
            <span className="ib-pmi-l">What&apos;s new</span>
            <span className="ib-pmi-n">{whatsNew}</span>
            {dot && <span className="ib-help-rowdot" aria-hidden="true" />}
          </Menu.Item>
        )}
        {onShortcuts && (
          <Menu.Item className="ib-pmi" label="Keyboard shortcuts" aria-keyshortcuts={mapKeys} onClick={onShortcuts} data-help-item="shortcuts">
            <Icon name="keyboard" />
            <span className="ib-pmi-l">Keyboard shortcuts</span>
            <ShortcutHint scope={inboxAppShortcuts} action="openMap" className="ib-kbd ib-pmi-kbd" listing />
          </Menu.Item>
        )}
        {onTour && (
          <Menu.Item className="ib-pmi" label="Take the tour" onClick={onTour} data-help-item="tour">
            <Icon name="play" />
            <span className="ib-pmi-l">Take the tour</span>
          </Menu.Item>
        )}
        <Menu.LinkItem className="ib-pmi" label="Docs" href={INBOX_DOCS_URL} target="_blank" rel="noopener noreferrer" closeOnClick data-help-item="docs">
          <Icon name="external" />
          <span className="ib-pmi-l">Docs</span>
        </Menu.LinkItem>
        <Menu.Separator className="ib-pm-sep" />
        <Menu.Item className="ib-pmi" label="Feedback" onClick={() => onFeedback('message')} data-help-item="feedback">
          <Icon name="comment" />
          <span className="ib-pmi-l">Feedback</span>
        </Menu.Item>
        <Menu.Item className="ib-pmi" label="Common questions" onClick={() => onFeedback('questions')} data-help-item="questions">
          <Icon name="question" />
          <span className="ib-pmi-l">Common questions</span>
        </Menu.Item>
        {connect && (
          <>
            <Menu.Separator className="ib-pm-sep" />
            <ConnectAgentMenuItem state={connectCopy.state} onCopy={() => void connectCopy.copy()} />
          </>
        )}
        <NewInboxHelpItem run={run} />
        <Menu.Separator className="ib-pm-sep" />
        <div className="ib-help-ver" data-help-version="">
          Plannotator {version}
        </div>
      </Menu.Popup>
      {/* Beside the menu, not in it: the positioner is `presentation`, so the status is allowed here. */}
      {connect && <ConnectLive announcement={connectCopy.announcement} />}
    </>
  );
}
