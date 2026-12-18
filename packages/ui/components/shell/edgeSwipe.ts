// The phone sheet follows a finger: a touch from the screen's left edge pulls the closed sheet out, a sideways drag
// on the open sheet or its scrim pushes it back, and the release springs the rest of the way from where it let go.
// A touch that moves more down than across is left to the page's scroll and pull to refresh. The Inbox rows ignore
// touches from this edge (packages/inbox/rowSwipe.ts `SWIPE_ROW_EDGE_PX`).

import { useEffect, useRef } from "react";
import type { MotionValue } from "motion/react";

/** How far from the left edge a touch may start to pull the closed sheet out. */
export const EDGE_SWIPE_PX = 24;
/** How far the finger moves before the touch is the sheet's or not. */
const DECIDE_PX = 10;
/** More across than down by this much, or the touch is not a drag. */
const ACROSS_RATIO = 1.2;
/** A release faster than this (px per ms) goes the way it was moving, whatever the progress. */
const FLICK = 0.35;
/** The release speed is read over the last moves within this many ms. */
const SPEED_WINDOW_MS = 80;

/** Whether a touch that has moved `dx`, `dy` drags the sheet: null until it has moved enough to say. */
export function decideDrag(dx: number, dy: number, opening: boolean): boolean | null {
	if (Math.hypot(dx, dy) < DECIDE_PX) return null;
	if (Math.abs(dx) < Math.abs(dy) * ACROSS_RATIO) return false;
	return opening ? dx > 0 : dx < 0;
}

/** Where the sheet is while the finger holds it: the progress it had plus the finger's travel over its width. */
export function dragProgress(from: number, dx: number, width: number): number {
	return Math.min(1, Math.max(0, from + dx / Math.max(1, width)));
}

/** Whether the sheet ends open: a flick goes its way, otherwise it ends open past half way. */
export function releaseOpens(progress: number, speed: number): boolean {
	if (speed > FLICK) return true;
	if (speed < -FLICK) return false;
	return progress > 0.5;
}

type Drag = {
	x: number;
	y: number;
	from: number;
	opening: boolean;
	taken: boolean | null;
	moves: { x: number; t: number }[];
};

/**
 * Listens on the document while on (a phone). `edge`: a touch from the left edge may open the closed sheet.
 * `setHeld(true)` mounts the sheet and hands its progress to the finger. The release sets `open` and lets go.
 */
export function useEdgeSwipe({
	on,
	edge,
	open,
	progress,
	width,
	setHeld,
	setOpen,
}: {
	on: boolean;
	edge: boolean;
	open: boolean;
	progress: MotionValue<number>;
	width: () => number;
	setHeld: (held: boolean) => void;
	setOpen: (open: boolean) => void;
}): void {
	const latest = useRef({ edge, open, width, setHeld, setOpen });
	latest.current = { edge, open, width, setHeld, setOpen };
	useEffect(() => {
		if (!on) return;
		let drag: Drag | null = null;
		const start = (event: TouchEvent) => {
			drag = null;
			if (event.touches.length !== 1) return;
			const touch = event.touches[0];
			const { open, edge } = latest.current;
			if (!open && !(edge && touch.clientX < EDGE_SWIPE_PX)) return;
			drag = { x: touch.clientX, y: touch.clientY, from: progress.get(), opening: !open, taken: null, moves: [{ x: touch.clientX, t: event.timeStamp }] };
		};
		const move = (event: TouchEvent) => {
			if (!drag) return;
			if (event.touches.length !== 1) {
				finish(event, true);
				return;
			}
			const touch = event.touches[0];
			const dx = touch.clientX - drag.x;
			if (drag.taken === null) {
				drag.taken = decideDrag(dx, touch.clientY - drag.y, drag.opening);
				if (drag.taken === null) return;
				if (!drag.taken) {
					drag = null;
					return;
				}
				// From here the touch is the sheet's: it never scrolls the page under it. Pulled from the edge, the sheet's
				// edge starts under the finger.
				drag.from = drag.opening ? dragProgress(0, touch.clientX, latest.current.width()) : progress.get();
				drag.x = touch.clientX;
				latest.current.setHeld(true);
			}
			if (event.cancelable) event.preventDefault();
			drag.moves.push({ x: touch.clientX, t: event.timeStamp });
			if (drag.moves.length > 8) drag.moves.shift();
			progress.set(dragProgress(drag.from, touch.clientX - drag.x, latest.current.width()));
		};
		const finish = (event: TouchEvent, cancelled: boolean) => {
			const d = drag;
			drag = null;
			if (!d?.taken) return;
			const recent = d.moves.filter((m) => event.timeStamp - m.t <= SPEED_WINDOW_MS);
			const first = recent[0] ?? d.moves[0];
			const last = d.moves[d.moves.length - 1];
			const speed = cancelled || last.t === first.t ? 0 : (last.x - first.x) / (last.t - first.t);
			latest.current.setOpen(releaseOpens(progress.get(), speed));
			latest.current.setHeld(false);
		};
		// A long touch can still turn into `contextmenu` while the finger moves (a row's menu): not while the sheet holds it.
		const menu = (event: Event) => {
			if (!drag?.taken) return;
			event.preventDefault();
			event.stopPropagation();
		};
		const end = (event: TouchEvent) => finish(event, false);
		const cancel = (event: TouchEvent) => finish(event, true);
		// WebKit decides at touchstart whether moves are cancellable, from the move listeners present then (pullRefresh.ts).
		document.addEventListener("touchstart", start, { passive: true, capture: true });
		document.addEventListener("touchmove", move, { passive: false, capture: true });
		document.addEventListener("touchend", end, { capture: true });
		document.addEventListener("touchcancel", cancel, { capture: true });
		document.addEventListener("contextmenu", menu, { capture: true });
		return () => {
			document.removeEventListener("contextmenu", menu, { capture: true });
			document.removeEventListener("touchstart", start, { capture: true });
			document.removeEventListener("touchmove", move, { capture: true });
			document.removeEventListener("touchend", end, { capture: true });
			document.removeEventListener("touchcancel", cancel, { capture: true });
		};
	}, [on, progress]);
}
