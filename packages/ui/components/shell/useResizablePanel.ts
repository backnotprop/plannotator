// Copied from the Workspaces app's useResizablePanel hook for the Inbox
// sidebar (the owner, 2026-10-09: the same component and motion).
// Port: the width persists through Plannotator's storage (the host's
// `storageBackend` seam, cookies by default) instead of localStorage, and only
// under a `storageKey`: without one it remembers nothing.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { storage } from "../../utils/storage";

interface UseResizablePanelOptions {
	storageKey?: string;
	defaultWidth?: number;
	minWidth?: number;
	maxWidth?: number;
	side?: "left" | "right";
	/**
	 * Dragging the raw pointer target below `minWidth * snapCloseRatio` calls
	 * this IMMEDIATELY (mid-drag, not at pointer-up). When `onSnapOpen` is
	 * also provided the gesture stays alive afterward so the still-held
	 * pointer can reverse the close (design contract §3); without it the
	 * legacy terminal behavior is kept (gesture ends at the snap).
	 */
	onSnapClose?: () => void;
	/**
	 * The reversal path: fires when a still-held drag crosses back ABOVE the
	 * close threshold after a snap-close, so the consumer reopens the panel
	 * and width tracking resumes. Providing this is what opts a callsite into
	 * reversible (contract-shaped) dismissal.
	 */
	onSnapOpen?: () => void;
	/** Close threshold as a fraction of minWidth. Contract §3: 0.5. */
	snapCloseRatio?: number;
	apply?: (width: number) => void;
	/**
	 * Fires on pointer-up when the pointer never traveled past
	 * `clickThreshold` — a genuine click on the handle, not a drag. Mirrors
	 * @plannotator/ui's 0.26.0 `useResizablePanel` seam exactly (UX backlog
	 * #9: the whole handle is the click-to-collapse target): the hook owns
	 * the pointer state machine, so this is the only reliable click signal.
	 * Never fires on a snap-close or on `pointercancel` (aborted gestures).
	 * When it fires, the width is left untouched (not committed/persisted).
	 */
	onClick?: () => void;
	/** Max pointer travel (px) still counted as a click. Default 4 (upstream's). */
	clickThreshold?: number;
	/**
	 * When set, the live maximum is `min(maxWidth, innerWidth - reserveViewport)`
	 * so the panel can never squeeze the remaining content below this many px
	 * (contract §3: the sidebar preserves ≥320px of main content). Applied at
	 * restore, on every drag frame, and on keyboard resize; an idle window
	 * resize is re-clamped by the next interaction, not reactively.
	 */
	reserveViewport?: number;
	/**
	 * Inbox addition (the list column beside an open thread): with
	 * reserveViewport, measure the room against this element's width instead
	 * of the window's, because the panel shares it with the sidebar. The
	 * announced maximum follows the element's resizes. An element with no
	 * layout yet (width 0) falls back to the window.
	 */
	container?: () => HTMLElement | null | undefined;
}

export interface ResizeHandleProps {
	isDragging: boolean;
	onPointerDown: (e: React.PointerEvent) => void;
	style: React.CSSProperties;
}

function getStoredWidth(storageKey: string | undefined, minWidth: number, maxWidth: number) {
	const saved = storageKey && storage.getItem(storageKey);
	if (!saved) return undefined;
	const n = Number(saved);
	// Clamp finite out-of-range values instead of rejecting (contract §3:
	// "clamp on every restore") — a width persisted under an older viable
	// range (e.g. the pre-polish 220 minimum) restores to the nearest viable
	// width, not the default. Non-finite garbage still falls to the default.
	if (!Number.isFinite(n)) return undefined;
	return Math.min(maxWidth, Math.max(minWidth, n));
}

export function useResizablePanel({
	storageKey,
	defaultWidth = 288,
	minWidth = 200,
	maxWidth = 600,
	side = "right",
	onSnapClose,
	onSnapOpen,
	snapCloseRatio = 0.5,
	apply,
	onClick,
	clickThreshold = 4,
	reserveViewport,
	container,
}: UseResizablePanelOptions) {
	// The live maximum: static unless reserveViewport asks for the
	// main-content floor. Computed at call time (never memoized) so a drag
	// after a window resize clamps against the current viewport.
	const effectiveMax = useCallback(() => {
		if (reserveViewport === undefined) return maxWidth;
		const room = container?.()?.clientWidth || window.innerWidth;
		return Math.max(minWidth, Math.min(maxWidth, room - reserveViewport));
	}, [maxWidth, minWidth, reserveViewport, container]);

	// With a container the room cannot be measured yet (the first render
	// comes before layout), so the restore keeps the stored width under the
	// design max; the consumer draws it clamped to the room (min(width,
	// maxWidth)), and a drag or a key press starts from that drawn width.
	const [width, setWidth] = useState(
		() => getStoredWidth(storageKey, minWidth, container ? maxWidth : effectiveMax()) ?? defaultWidth,
	);
	const [isDragging, setIsDragging] = useState(false);

	// The ANNOUNCED maximum tracks the operable one (contract §3: correct
	// aria-valuemax): with reserveViewport, drag and keyboard clamp to
	// min(maxWidth, innerWidth - reserve), so the separator must announce
	// that same bound — a static 520 on a 700px window would promise a range
	// End cannot reach. Recomputed on window resize; without reserveViewport
	// the design max is already the operable max and no listener mounts.
	// A layout effect: the room is measured before the first paint, so the
	// announced range is right from the first frame.
	const [liveMax, setLiveMax] = useState(effectiveMax);
	useLayoutEffect(() => {
		if (reserveViewport === undefined) return;
		const onResize = () => setLiveMax(effectiveMax());
		onResize();
		window.addEventListener("resize", onResize);
		const el = container?.();
		const observer = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
		if (el) observer?.observe(el);
		return () => {
			window.removeEventListener("resize", onResize);
			observer?.disconnect();
		};
	}, [effectiveMax, reserveViewport, container]);

	const widthRef = useRef(width);
	const startXRef = useRef(0);
	const startWidthRef = useRef(0);
	// The width before the gesture (the stored one, maybe wider than the room): a click or a drag that changed nothing keeps it.
	const preDragWidthRef = useRef(0);
	const draggingRef = useRef(false);
	// True while THIS gesture has snap-closed the panel and not yet reversed.
	const closedRef = useRef(false);
	// Latches true once the pointer travels past clickThreshold —
	// distinguishes a click from a drag. Reset on each pointerdown.
	const movedRef = useRef(false);
	const latestXRef = useRef(0);
	const rafRef = useRef<number | null>(null);
	// Inbox addition: the gesture's own pointer, and its listeners' removal. Another finger neither moves nor ends it.
	const pointerRef = useRef<number | undefined>(undefined);
	const endRef = useRef<(() => void) | null>(null);
	const releaseCaptureRef = useRef<(() => void) | null>(null);

	// Latest-refs via effect, NOT render-time writes: the React Compiler
	// treats a ref mutated during render as a rules violation and bails out
	// of compiling every consumer of this hook (the heaviest shell surfaces).
	// The refs are only read inside pointer/keyboard handlers, which always
	// run after the effect has stamped the latest values.
	const applyRef = useRef(apply);
	const onSnapCloseRef = useRef(onSnapClose);
	const onSnapOpenRef = useRef(onSnapOpen);
	const onClickRef = useRef(onClick);
	useEffect(() => {
		applyRef.current = apply;
		onSnapCloseRef.current = onSnapClose;
		onSnapOpenRef.current = onSnapOpen;
		onClickRef.current = onClick;
	});

	const flush = useCallback(() => {
		rafRef.current = null;
		if (!draggingRef.current) return;
		const delta =
			side === "right"
				? startXRef.current - latestXRef.current
				: latestXRef.current - startXRef.current;
		const raw = startWidthRef.current + delta;
		const closeThreshold = minWidth * snapCloseRatio;

		if (onSnapCloseRef.current) {
			if (!closedRef.current && raw < closeThreshold) {
				// Below the dismiss threshold: close NOW, mid-drag (contract §3 —
				// never wait for pointer-up). Width state stays at the pre-drag
				// value so a reversal (or the next open) lands somewhere sane.
				widthRef.current = startWidthRef.current;
				applyRef.current?.(startWidthRef.current);
				setWidth(startWidthRef.current);
				if (onSnapOpenRef.current) {
					// Reversible close: the gesture stays alive so crossing back
					// above the threshold reopens before release.
					closedRef.current = true;
					onSnapCloseRef.current();
					return;
				}
				// Legacy terminal close (no reversal wired): end the gesture.
				draggingRef.current = false;
				releaseCaptureRef.current?.();
				setIsDragging(false);
				onSnapCloseRef.current();
				return;
			}
			if (closedRef.current) {
				if (raw < closeThreshold) return; // still below — stay closed
				// Reversal: the held pointer crossed back — reopen and resume
				// tracking from the live raw target.
				closedRef.current = false;
				onSnapOpenRef.current?.();
			}
		}

		const w = Math.min(effectiveMax(), Math.max(minWidth, raw));
		widthRef.current = w;
		if (applyRef.current) applyRef.current(w);
		else setWidth(w);
	}, [side, minWidth, snapCloseRatio, effectiveMax]);

	const onPointerDown = useCallback(
		(e: React.PointerEvent) => {
			if (e.button !== 0) return;
			if (draggingRef.current && e.pointerId !== pointerRef.current) return;
			e.preventDefault();
			// The same pointer pressing again: its release never arrived, so that gesture's listeners go first.
			endRef.current?.();
			const pointerId = e.pointerId;
			pointerRef.current = pointerId;
			const captureTarget = e.currentTarget instanceof Element ? e.currentTarget : null;
			releaseCaptureRef.current?.();
			if (captureTarget && typeof captureTarget.setPointerCapture === "function") {
				try {
					captureTarget.setPointerCapture(pointerId);
				} catch {
					// Ignore synthetic events or detached targets in tests.
				}
			}
			const releaseCapture = () => {
				if (!captureTarget || typeof captureTarget.releasePointerCapture !== "function") return;
				try {
					if (typeof captureTarget.hasPointerCapture === "function" && !captureTarget.hasPointerCapture(pointerId)) {
						return;
					}
					captureTarget.releasePointerCapture(pointerId);
				} catch {
					// Ignore if capture was already released by the browser.
				}
			};
			releaseCaptureRef.current = releaseCapture;
			startXRef.current = e.clientX;
			// A width restored or kept from a wider window is drawn clamped to
			// the room there is now: the drag starts from the drawn width, so
			// the first pixels of travel move the edge.
			preDragWidthRef.current = widthRef.current;
			startWidthRef.current = Math.min(effectiveMax(), widthRef.current);
			latestXRef.current = e.clientX;
			closedRef.current = false;
			movedRef.current = false;
			draggingRef.current = true;
			setIsDragging(true);

			const onMove = (ev: PointerEvent) => {
				if (!draggingRef.current || ev.pointerId !== pointerId) return;
				latestXRef.current = ev.clientX;
				if (Math.abs(latestXRef.current - startXRef.current) > clickThreshold)
					movedRef.current = true;
				if (rafRef.current == null) rafRef.current = requestAnimationFrame(flush);
			};
			const cleanup = () => {
				releaseCapture();
				if (releaseCaptureRef.current === releaseCapture) releaseCaptureRef.current = null;
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onUp);
				endRef.current = null;
			};
			// A gesture that changed nothing. A consumer with a `container` draws the stored width clamped by its
			// stylesheet, so it gets that width back and follows the room when it returns; another keeps the drawn one.
			const restore = () => {
				widthRef.current = preDragWidthRef.current;
				applyRef.current?.(container ? preDragWidthRef.current : startWidthRef.current);
				setWidth(widthRef.current);
			};
			function onUp(ev: PointerEvent) {
				if (ev.pointerId !== pointerId) return;
				// pointercancel = the browser aborted the gesture (palm
				// rejection, a system gesture, focus loss). It is NOT a
				// completed click — only clean up drag state, never collapse.
				const cancelled = ev.type === "pointercancel";
				// Inbox addition: a drag released before its last frame ran takes that movement now, not never.
				if (rafRef.current != null && movedRef.current && !cancelled) {
					cancelAnimationFrame(rafRef.current);
					flush();
				}
				// Released (or aborted) while snap-closed: the close already
				// happened and stands; never persist a below-threshold width
				// (contract §3) and never double-fire collapse via onClick.
				const endedClosed = closedRef.current;
				draggingRef.current = false;
				closedRef.current = false;
				if (rafRef.current != null) {
					cancelAnimationFrame(rafRef.current);
					rafRef.current = null;
				}
				setIsDragging(false);
				if (!endedClosed) {
					if (onClickRef.current && !movedRef.current && !cancelled) {
						// A pointerdown+up that never crossed the threshold is a
						// click, not a resize — fire onClick (collapse) and leave
						// the width untouched. Mirrors the package hook (0.26.0).
						// Inbox addition: the few pixels it moved are undone too.
						restore();
						onClickRef.current();
					} else if (widthRef.current === startWidthRef.current) {
						// Inbox addition: a drag that ends where it began (an edge with no room to
						// widen into) changes nothing, so the stored width stays.
						restore();
					} else {
						// widthRef is always clamped ≥ minWidth here, so only
						// accepted widths ever reach storage.
						setWidth(widthRef.current);
						if (storageKey) storage.setItem(storageKey, String(widthRef.current));
					}
				}
				cleanup();
			}

			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onUp);
			endRef.current = cleanup;
		},
		[flush, storageKey, clickThreshold, effectiveMax, container],
	);

	/**
	 * Keyboard/imperative resize (contract §3 separator behavior): clamps to
	 * the viable range — the pointer-only dismissal threshold NEVER applies
	 * here — applies, commits, and persists in one step.
	 */
	const resizeTo = useCallback(
		(px: number) => {
			const w = Math.min(effectiveMax(), Math.max(minWidth, px));
			widthRef.current = w;
			applyRef.current?.(w);
			setWidth(w);
			if (storageKey) storage.setItem(storageKey, String(w));
		},
		[effectiveMax, minWidth, storageKey],
	);

	// No double-click handler on purpose (UX backlog #9): the old
	// onDoubleClick auto-fit (resetWidth) is retired everywhere — double-click
	// on an edge does nothing.
	return {
		width,
		isDragging,
		resizeTo,
		/** Viable range for aria-valuemin/max on the separator. maxWidth is
		 * the OPERABLE max (viewport-aware when reserveViewport is set), so
		 * the announced range is always reachable. */
		minWidth,
		maxWidth: liveMax,
		handleProps: {
			isDragging,
			onPointerDown,
			style: { touchAction: "none" },
		} as ResizeHandleProps,
	};
}
