import type { RefObject } from 'react';
import { isCoordinatorChat } from '../coordinator/coordinatorStore';
import { readRoute, routeOf, type Route } from '../app/route';
import { closeByPerson, closeTo } from '../app/focus';
import { currentHash, hashOf, writeRoute } from '../app/writeRoute';
import { sameScreenAnyView } from '../fileView';
import { fullMark, fileEntryOp, pageBackPastSwitch, type FrameMove } from '../fullScreenOrigin';
import { backBy, backTo } from '../history';
import type { ThreadPaneProps } from './paneProps';
import { countUsage } from '../usageApi';
import { decideViewerCloses } from '../app/decideViewer';

/** Whether a file-open call opens an artifact (counted once): a file other than the one on screen, not a Back through history. */
export function artifactOpening(onScreen: string | undefined, opening: string, options?: { back?: boolean }): boolean {
  return onScreen !== opening && !options?.back;
}

/** A thread pane's file opener (ThreadPane's `onOpenFile`): the file in the address, its frames kept as history entries. */
export function fileOpener(routeRef: RefObject<Route>): ThreadPaneProps['onOpenFile'] {
  return (file, options) => {
    if (!file && decideViewerCloses(routeRef.current.thread)) return;
    if (!file) return (options?.closes ? closeByPerson : closeTo)({ ...routeRef.current, file });
    // The anonymous usage totals: an artifact opened (another file than the one on screen; not a view, version or Back).
    if (artifactOpening(routeRef.current?.file?.id, file.id, options)) countUsage('inbox.artifacts.opened');
    // A call that names no view keeps the one in the address (the pane names it for a step, a version, a linked page).
    const keepView = file.view === undefined ? (routeRef.current.file?.view ?? null) : file.view;
    const next = { ...routeRef.current, ref: null, file: { ...file, view: keepView } };
    /** Show `next` the way fullScreenOrigin.ts names (the history is the stack of frames). */
    const show = (request: { move?: FrameMove; replace?: boolean }) => {
      const op = fileEntryOp({ hash: currentHash(), state: window.history.state }, hashOf(next), request);
      if (op.kind === 'back') {
        // Back onto the entry beside the thread; where asked, it then shows the file on screen now (a step inside full screen kept).
        const land = op.land;
        const landThere =
          land === null
            ? undefined
            : () => {
                if (currentHash() !== land && readRoute().thread === next.thread) writeRoute(next, { replace: true });
              };
        if (backBy(op.steps, window.history, landThere)) return;
        return writeRoute(next, { replace: true, fullMark: null });
      }
      if (op.kind === 'replace') writeRoute(next, op.keep ? { replace: true } : { replace: true, fullMark: op.mark });
      else writeRoute(next, { fullMark: op.mark });
    };
    // The coordinator has no stack of file entries to pop. Keep the switch's
    // origin for Escape and ×, including a full-screen file over another file.
    if (isCoordinatorChat(next.thread)) {
      const move = options?.move;
      const mark = fullMark(window.history.state);
      if (move === 'exit-full' && mark?.over) return writeRoute(routeOf(mark.over), { replace: true, fullMark: null });
      if (move === 'exit-full' || move === 'show-side') return writeRoute(next, { replace: true, fullMark: null });
      if (move === 'switch-full' || move === 'open-full') return show({ move });
      // A file opened full screen from the chat itself is an entry of its own: Back returns to the chat, never past it.
      if (!routeRef.current.file && next.file.view === 'full') return show({});
      return writeRoute(next, { replace: true, fullMark: next.file.view === 'full' ? mark : null });
    }
    if (options?.back) {
      // A linked page's Back in a full screen the switch entered on that page: back past the switch's entry and the
      // page beside the thread, then full screen again with the switch, so × and Back still come back beside the thread.
      if (
        pageBackPastSwitch({ hash: currentHash(), state: window.history.state }, hashOf(next), sameScreenAnyView) &&
        backBy(2, window.history, () => {
          if (readRoute().thread === next.thread) show({ move: 'switch-full' });
        })
      ) {
        return;
      }
      // Back through a linked page's stack: the browser's Back when this entry was opened from there,
      // whatever view that entry names (a pick swapped only the entry on screen); once it lands,
      // the view the person is in now replaces the one it named.
      const view = next.file.view;
      const viewThere = view
        ? () => {
            const now = readRoute();
            if (now.file && now.file.view !== view) writeRoute({ ...now, file: { ...now.file, view } }, { replace: true });
          }
        : undefined;
      if (backTo(hashOf(next), window.history, sameScreenAnyView, viewThere)) return;
    }
    show({ move: options?.move, replace: options?.replace });
  };
}
