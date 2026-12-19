/** Delete before merge: `?tip=b` draws the Refresh tip without Got it, for the owner's pick between the two. */
export const REFRESH_TIP_BARE = typeof location !== 'undefined' && new URLSearchParams(location.search).get('tip') === 'b';
