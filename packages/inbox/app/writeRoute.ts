/** The route written back to the address, as a new history entry or in place. */

import { isCoordinatorChat } from '../coordinator/coordinatorStore';
import { clearPhoneTabs, paneChange, phoneTabs, withoutFile } from '../coordinator/paneHistory';
import { isPhone } from '../phone';
import { systemHashOf } from '../system/route';
import { localHashOf } from '../pulls/localRoute';
import { sheetLayoutHash } from '../prs/tableModel';
import { pushScreen, whileWritingRoute } from '../history';
import { withFullMark, type FullMark } from '../fullScreenOrigin';
import { settingsHash } from '../settingsRoute';
import { boardFilterHash } from '../board/model';
import { writeReviewAt } from './reviewAt';
import { readRoute, type Route } from './route';
import { wallMarkFor } from './wallReturn';
import { viewScopeHash } from '../pulls/viewScope';
import { routedAway } from '../threadTab';
import { onSpacesPath, spacesHashOfPath, spacesPathOf } from '../spaces/spacesPath';

/** The route's hash, `#thread=…` (empty for the list at rest). */
export function hashOf(route: Route): string {
  let hash = '';
  if (route.page === 'settings') hash = settingsHash(route);
  else if (route.page === 'whats-new') hash = new URLSearchParams({ 'whats-new': route.version ?? '' }).toString();
  else if (route.page === 'drafts') hash = 'drafts';
  else if (route.page === 'accounts') hash = 'accounts';
  else if (route.page === 'grid') hash = 'grid';
  else if (route.page === 'spaces') hash = route.space ? `spaces=${encodeURIComponent(route.space)}` : 'spaces';
  else if (route.page === 'decide') hash = `decide=${route.decide ?? 'a'}` + (route.decideItem ? `&item=${route.decideItem}` : '');
  else if (route.page === 'artifacts') hash = route.pinned ? 'artifacts=pinned' : 'artifacts';
  else if (route.page === 'scheduled') hash = route.scheduled ? `routine=${encodeURIComponent(route.scheduled)}${route.routineRuns ? '&runs' : ''}` : 'routines';
  else if (route.page === 'board')
    hash =
      (route.board && route.board !== 'lanes' ? `board=${route.board}` : 'board') +
      boardFilterHash({ project: route.project, initiative: route.initiative }) +
      (route.card ? `&card=${encodeURIComponent(route.card)}` : '');
  else if (route.page === 'reviews')
    hash =
      'reviews' +
      (route.project ? `&project=${encodeURIComponent(route.project)}` : '') +
      (route.view && route.view !== 'all' ? `&view=${route.view}` : '') +
      (route.stack ? `&stack=${encodeURIComponent(route.stack)}` : '') +
      (route.stack && route.layer ? `&layer=${encodeURIComponent(route.layer)}${viewScopeHash(route.scope)}` : '') +
      (!route.layer && route.backLayer ? `&back=${encodeURIComponent(route.backLayer)}` : '') +
      systemHashOf(route) +
      localHashOf(route) +
      (route.new ? '&new' : '');
  else if (route.page === 'prs')
    hash =
      'prs' +
      (route.project ? `&project=${encodeURIComponent(route.project)}` : '') +
      (route.view && route.view !== 'all' ? `&view=${route.view}` : '') +
      (route.prsView === 'merged' ? '&state=merged' : '') +
      sheetLayoutHash(route.prsLayout) +
      (route.stack ? `&stack=${encodeURIComponent(route.stack)}` : '') +
      (route.stack && route.layer ? `&layer=${encodeURIComponent(route.layer)}${viewScopeHash(route.scope)}${route.prsFrom === 'sheet' ? '&from=sheet' : route.prsFrom === 'reviews' ? '&from=reviews' : ''}` : '');
  else if (route.page === 'tour') hash = `tour=${route.step ?? 1}`;
  else {
    const params = new URLSearchParams();
    if (route.reviews) {
      if (route.reviews.project) params.set('project', route.reviews.project);
      if (route.reviews.view !== 'all') params.set('view', route.reviews.view);
    }
    if (route.machine) params.set('machine', route.machine);
    if (route.agent) params.set('agent', route.agent);
    if (route.tag) params.set('tag', route.tag);
    if (route.project) params.set('project', route.project);
    if (route.thread) params.set('thread', route.thread);
    if (route.thread && route.decide) params.set('decide', route.decide);
    if (route.msg) params.set('msg', route.msg);
    if (route.thread && route.artifacts) params.set('artifacts', '');
    if (route.thread && route.artifacts && route.links) params.set('links', '');
    if (route.thread && route.file) {
      params.set('file', route.file.id);
      if (route.file.version === 'sent') params.set('v', 'sent');
      if (route.file.focus) params.set('at', route.file.focus);
      if (route.file.linked) params.set('linked', route.file.linked);
      // The view rides the address (fileView.ts), so a reload or a shared link opens the same way.
      if (route.file.view) params.set('view', route.file.view);
      // A question's picture choices (optionSets.ts): a reload and Back keep stepping through them.
      if (route.file.set) params.set('set', route.file.set);
    }
    if (route.thread && route.ref && !route.file) {
      params.set('ref', route.ref.path);
      params.set('in', route.ref.messageId);
      if (route.ref.from) params.set('from', route.ref.from);
      if (route.ref.line) params.set('line', String(route.ref.line));
      if (route.ref.lineEnd) params.set('to', String(route.ref.lineEnd));
      if (route.ref.skill) params.set('skill', '');
      if (route.ref.full) params.set('view', 'full');
    }
    if (route.thread && route.guide) params.set('guide', route.guide);
    if (route.thread && route.guide) writeReviewAt(params, route.guideAt);
    // A thread opened from a Board card: its way back is the card (`&card=crd_…`).
    if (route.thread && route.card) params.set('card', route.card);
    if (route.thread && route.card && route.board && route.board !== 'lanes') params.set('from', route.board);
    if (route.thread && route.card && route.boardProject) params.set('board-project', route.boardProject);
    if (route.thread && route.card && route.boardInitiative) params.set('board-initiative', route.boardInitiative);
    // `&artifacts`, `&links` and `&files`, flags: written without their empty `=`.
    hash = params.toString().replace(/(^|&)(artifacts|links|files)=(?=&|$)/g, '$1$2');
    if (route.reviews) hash = hash ? `reviews&${hash}` : 'reviews';
  }
  return hash ? `#${hash}` : '';
}

/** The hash the page shows now, in hashOf's spelling (`#` alone reads as none). */
export function currentHash(): string {
  return window.location.hash === '#' ? '' : window.location.hash || spacesHashOfPath(window.location.pathname);
}

/**
 * Write the route to the hash. `replace` swaps the current history entry
 * instead of adding one: stepping between a thread's attachments, so one
 * Back returns to the thread rather than through every file. The entry keeps
 * its state (the screen it was opened from, history.ts), so that Back is still
 * the browser's Back on a phone.
 */
export function writeRoute(route: Route, options: { replace?: boolean; fullMark?: FullMark | null } = {}): void {
  // The Artifacts view belongs to the thread it was opened in: another thread, or a message to land on, opens on the messages.
  if (route.artifacts && (route.thread !== readRoute().thread || route.msg)) route = { ...route, artifacts: false };
  const hash = hashOf(route);
  // A thread's own tab never shows another thread: that goes to its own tab or the Inbox tab (threadTab.ts).
  if (routedAway(route, hash)) return;
  // Spaces has a path of its own (spaces/spacesPath.ts); leaving it, every other page is a hash on `/` again.
  const spaces = route.page === 'spaces';
  const next = spaces ? spacesPathOf(route.space) + window.location.search : onSpacesPath() ? `/${window.location.search}${hash}` : hash || window.location.pathname + window.location.search;
  // The alias `#spaces=…` and the path stand for one route: a write that only moves the address still writes it.
  const moves = spaces ? window.location.hash !== '' || window.location.pathname !== spacesPathOf(route.space) : onSpacesPath();
  // Leaving the tour takes the tour's own entry, whatever leads out of it (a sidebar row, a search result, a link),
  // so the browser's Back never reopens #tour=N.
  const from = readRoute();
  const leavingTour = from.page === 'tour' && route.page !== 'tour';
  // `fullMark`: the entry's full-screen mark (fullScreenOrigin.ts). Absent: a replace keeps the one on screen, a push sets none.
  const chat = from.thread && isCoordinatorChat(from.thread) ? from.thread : null;
  const change = chat && paneChange(from, route, isPhone(), !!phoneTabs(chat));
  const mark = change && !route.file ? null : options.fullMark;
  if (change === 'replace' || (!change && options.replace) || leavingTour) {
    const previous = change && (route.file || route.ref) ? clearPhoneTabs(window.history.state) : window.history.state;
    const state = mark === undefined ? previous : withFullMark(previous, mark);
    if (hash !== currentHash() || moves || state !== window.history.state) window.history.replaceState(state, '', next);
  } else if (moves && hash === currentHash()) {
    window.history.replaceState(window.history.state, '', next);
  } else {
    // The coordinator remembers its own tabs. An older history entry must
    // never reopen a file the person has since closed.
    if (chat && (from.file || from.ref) && !isPhone() && route.thread !== chat) {
      window.history.replaceState(withFullMark(window.history.state, null), '', hashOf(withoutFile(from)));
    }
    // Each entry remembers the one it was opened from, so a phone's way back can be the browser's own Back (closeTo).
    pushScreen(hash, currentHash(), next, window.history, { ...wallMarkFor(route), ...(mark ? withFullMark(null, mark) : {}) });
  }
  // Its own hashchange: a Back still on its way does not land in it (history.ts settleLanding).
  whileWritingRoute(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
}
