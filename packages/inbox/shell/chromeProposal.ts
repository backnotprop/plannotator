// PROPOSAL, not shipped: where the sidebar button and Back / Forward sit in a browser window. `?chrome=a|b|c` on the
// address picks one; without it nothing changes. To drop the proposal: delete this file and chromeProposal.css, their
// import in apps/inbox/index.css, and the three uses of CHROME in shell/sidebar.tsx and shell/DesktopRail.tsx.
//   a: one fixed corner control, the sidebar button alone, at the window's top-left on every page
//   b: a, with Back and Forward beside it (the strip Plannotator Desktop already draws)
//   c: the button stays in each page's header, and Back and Forward join it there

export type ChromeLook = 'a' | 'b' | 'c';

function read(): ChromeLook | null {
  if (typeof window === 'undefined' || /\bPlannotatorDesktop\//.test(navigator.userAgent)) return null;
  const look = new URLSearchParams(window.location.search).get('chrome');
  return look === 'a' || look === 'b' || look === 'c' ? look : null;
}

export const CHROME: ChromeLook | null = read();
if (CHROME) document.documentElement.setAttribute('data-chrome', CHROME);
