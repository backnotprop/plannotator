/**
 * Dev comparison of the views' row, to delete once the owner picks: `?views=b` in the page's address draws the chips
 * look (viewsLookB.css), anything else the words. Never a setting. Deleting it: this file, viewsLookB.css and its
 * `@import` in apps/inbox/index.css, and `data-look` in components/ViewSwitchBar.tsx.
 */
export const viewsLook = (): 'a' | 'b' => (typeof location !== 'undefined' && new URLSearchParams(location.search).get('views') === 'b' ? 'b' : 'a');
