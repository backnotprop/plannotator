// PROPOSAL, not shipped (chromeProposal.ts): what the strip holds beyond the sidebar button, Back and Forward.

import { useEffect, useState } from 'react';
import { useSidebar } from '@plannotator/ui/components/shell';
import { Tip } from '@plannotator/ui/components/inbox-thread/Tip';
import { Icon } from '../icons';
import { openComposer } from '../compose/openComposer';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { withShortcut } from '../shortcuts/hint';
import { CHROME_DOT, CHROME_NEW } from './chromeProposal';

/** new=strip: New message after Forward, only while the sidebar (which holds its own) is closed. */
function StripCompose() {
  const { open } = useSidebar();
  if (open) return null;
  return (
    <Tip content={withShortcut('New message', { scope: inboxAppShortcuts, action: 'compose' })}>
      <button type="button" className="ib-drail-btn" aria-label="New message" aria-haspopup="dialog" data-strip-compose="" onClick={() => openComposer({ body: '' })}>
        <Icon name="compose" size={16} />
      </button>
    </Tip>
  );
}

/** What waits on the person inside the closed sidebar: the sum of its rows' counts (the peek's copy stays mounted). */
function waitingInside(): number {
  let sum = 0;
  for (const el of document.querySelectorAll('.ib-peek .ib-side .ib-n')) sum += Number.parseInt(el.textContent ?? '', 10) || 0;
  return sum;
}

/**
 * dot=1: lit when the sidebar's counts rose after it was closed; out once it is opened or peeked (the person saw
 * them), which also takes the new sum as the next baseline. No motion.
 */
function StripDot() {
  const { open } = useSidebar();
  const [lit, setLit] = useState(false);
  useEffect(() => {
    setLit(false);
    if (open) return;
    let seen = waitingInside();
    const look = () => {
      const now = waitingInside();
      if (document.querySelector('.ib-peek[data-visible]')) { seen = now; setLit(false); return; }
      if (now > seen) setLit(true);
      else if (now < seen) seen = now;
    };
    const watch = new MutationObserver(look);
    const peek = document.querySelector('.ib-peek');
    if (peek) watch.observe(peek, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-visible'] });
    return () => watch.disconnect();
  }, [open]);
  return lit ? <span className="ib-sb-trigger-dot ib-drail-dot" data-strip-dot="" aria-hidden="true" /> : null;
}

export function StripExtras() {
  return (
    <>
      {CHROME_NEW && <StripCompose />}
      {CHROME_DOT && <StripDot />}
    </>
  );
}
