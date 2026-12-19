// PROPOSAL, not shipped: one strip at a browser window's top-left, the same on every page. `?chrome=b` on the address
// turns it on; without it nothing changes. Plannotator Desktop keeps its own strip (shell/DesktopRail.tsx).
//   chrome=b            the sidebar button, then Back and Forward: at the sidebar's right edge while it is open,
//                       beside the button while it is closed or peeking. Every page header loses its own button.
//   chrome=b&new=strip  the alternative: closed, New message follows Forward in the strip and leaves the list header.
//   chrome=b&dot=1      the sidebar button's dot also lights for something new inside the closed sidebar.
//   chrome=b&up=0       for comparison only: a full-screen thread and Settings without their "Inbox" way back.
// To drop the proposal: delete this file, chromeProposalParts.tsx and chromeProposal.css, their import in
// apps/inbox/index.css, the CHROME uses in shell/sidebar.tsx, and DesktopRail's `tips` and `children` (and
// HistoryButtons' Tip) in shell/DesktopRail.tsx.

function read(): URLSearchParams | null {
  if (typeof window === 'undefined' || /\bPlannotatorDesktop\//.test(navigator.userAgent)) return null;
  const query = new URLSearchParams(window.location.search);
  return query.get('chrome') === 'b' ? query : null;
}

const query = read();
export const CHROME = query !== null;
export const CHROME_NEW = query?.get('new') === 'strip';
export const CHROME_DOT = query?.get('dot') === '1';
if (query) {
  const root = document.documentElement;
  root.setAttribute('data-chrome', 'b');
  if (CHROME_NEW) root.setAttribute('data-chrome-new', '');
  if (query.get('up') === '0') root.setAttribute('data-chrome-up', '0');
}
