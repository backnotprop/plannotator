import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { ClaudeIcon, CodexIcon, OpenCodeIcon, PiIcon } from '@plannotator/ui/components/icons/AgentIcons';
import { connectPrompt } from '../connectPrompt';
import { Icon } from '../icons';

/** How long the label reads "Copied" after a copy. */
export const CONNECT_COPIED_MS = 2000;
/** A failed copy stays on screen a little longer, so it is read. */
export const CONNECT_COPY_FAILED_MS = 4000;
export const CONNECT_COPIED_ANNOUNCEMENT = 'Connect prompt copied.';
export const CONNECT_COPY_FAILED_ANNOUNCEMENT = "Couldn't copy the connect prompt.";

/**
 * "Connect agent" (owner approval 2026-10-13, design record
 * `inbox-sidebar-connect-prompt`; its look amended 2026-10-15 by
 * `inbox-connect-row`, option 1b; its words "Connect agent" since the owner,
 * 2026-11-23, it read "Copy prompt"): an outlined pill with the four agent
 * marks and "Connect agent", which copies the prompt an agent on this
 * computer needs to connect itself (connectPrompt.ts). The sidebar's foot
 * draws it above the Update button (or "What's new in X") and Settings, and
 * Settings → Agents draws the same pill by its title, always, so it can be
 * found again once the sidebar's has been turned off; the Help menu has its
 * copy as a plain row (`ConnectAgentMenuItem`, below), phone included. Only a copy button: no
 * preview, no tooltip, no shortcut. The label says "Copied" for 2 s (or
 * "Couldn't copy"), the marks stay, focus stays on it, and a polite live
 * region says the same. Its name reads "Connect agent by copying a prompt":
 * the visible words first, then what a click does (the hidden words start
 * with a word: Chromium puts a space before them). Not navigation, so the
 * phone sheet stays open to show it. The sidebar's pill is not drawn on a
 * phone (owner: it does not need to show there; sidebarItems.ts); the tailnet
 * page on a desktop shows it. The Agents page's pill shows on a phone too.
 */
export function ConnectAgentPill({ mcpCommand }: { mcpCommand: readonly string[] | null }) {
  const { state, announcement, copy } = useConnectCopy(mcpCommand);
  return (
    <>
      <button
        type="button"
        className="ib-cpill"
        data-connect-prompt={state}
        onClick={() => void copy()}
      >
        <PillFace state={state} />
      </button>
      <ConnectLive announcement={announcement} />
    </>
  );
}

/**
 * The pill's copy as a plain row of the Help menu (components/HelpMenu.tsx; the owner, 2026-12-01: the sidebar's pill
 * turns itself off, so the Help menu always has it, and as its own row it "no longer needs the pill look"; 2026-12-01
 * again: "keep the damn agent icons"): the pill's four agent marks at their size from the rows' icon column, and
 * "Connect agent"; then the marks stay with the check and "Copied" for 2 s (or the warning and "Couldn't copy"). A Base UI
 * item, so the arrows, Home/End, type-ahead, Enter and Space reach it like the other rows (a `menuitem`, named by the
 * sidebar button's words). A press copies and the menu stays open (`closeOnClick={false}`), as the phone sheet stays
 * open for the sidebar's pill: "Copied" is the only answer, so it has to be seen; focus stays on it. The state and the
 * live region belong to the menu (`useConnectCopy`, `ConnectLive`): a status may not sit inside a `menu`.
 */
export function ConnectAgentMenuItem({ state, onCopy }: { state: ConnectCopyState; onCopy: () => void }) {
  return (
    <Menu.Item className="ib-pmi" label="Connect agent" closeOnClick={false} onClick={onCopy} data-connect-prompt={state} data-help-item="connect">
      <AgentMarks />
      {state === 'idle' ? (
        <span className="ib-pmi-l">
          Connect agent<span className="ib-sr"> by copying a prompt</span>
        </span>
      ) : (
        <>
          <Icon name={state === 'copied' ? 'check' : 'warn'} />
          <span className="ib-pmi-l">{state === 'copied' ? 'Copied' : "Couldn't copy"}</span>
        </>
      )}
    </Menu.Item>
  );
}

/** The four agent marks the pill and the Help menu's row lead with, in this order, decorative. */
function AgentMarks() {
  return (
    <span className="ib-cpill-ags" aria-hidden="true">
      <ClaudeIcon className="ib-cpill-ag" />
      <CodexIcon className="ib-cpill-ag" />
      <PiIcon className="ib-cpill-ag" />
      <OpenCodeIcon className="ib-cpill-ag" />
    </span>
  );
}

function PillFace({ state }: { state: ConnectCopyState }) {
  return (
    <>
      <AgentMarks />
      {state === 'idle' ? (
        <span className="ib-cpill-l">
          Connect agent<span className="ib-sr"> by copying a prompt</span>
        </span>
      ) : (
        <>
          <Icon name={state === 'copied' ? 'check' : 'warn'} />
          <span className="ib-cpill-l">{state === 'copied' ? 'Copied' : "Couldn't copy"}</span>
        </>
      )}
    </>
  );
}

export function ConnectLive({ announcement }: { announcement: string }) {
  return (
    <div className="ib-sr" role="status" aria-live="polite" data-connect-prompt-live="">
      {announcement}
    </div>
  );
}

export type ConnectCopyState = 'idle' | 'copied' | 'failed';

/** The pill's copy: the state its label shows, the live region's words, and the press. */
export function useConnectCopy(mcpCommand: readonly string[] | null) {
  const [state, setState] = useState<ConnectCopyState>('idle');
  const [announcement, setAnnouncement] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef(0);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = async () => {
    const mine = ++attempt.current;
    const ok = await copyTextToClipboard(connectPrompt(mcpCommand));
    if (mine !== attempt.current) return;
    if (timer.current) clearTimeout(timer.current);
    setState(ok ? 'copied' : 'failed');
    // The same words twice in a row are not read again: a trailing no-break space makes each one new.
    const words = ok ? CONNECT_COPIED_ANNOUNCEMENT : CONNECT_COPY_FAILED_ANNOUNCEMENT;
    setAnnouncement((last) => (last === words ? `${words}\u00a0` : words));
    timer.current = setTimeout(() => setState('idle'), ok ? CONNECT_COPIED_MS : CONNECT_COPY_FAILED_MS);
  };
  return { state, announcement, copy };
}
