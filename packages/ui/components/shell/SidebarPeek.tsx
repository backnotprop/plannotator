// Ported from the Workspaces app's SidebarPeek component and its
// useIsDesktopLg hook for the Inbox sidebar (the owner, 2026-10-09: the same
// component and motion). Port: the panel shows the Inbox's own navigation,
// handed in as `children` (Workspaces renders AppSidebarContent here);
// Tailwind classes became `ib-` classes in inbox.css; the hidden panel also
// turns `visibility: hidden` once its slide-out ends (inbox.css), so the page
// holds one visible navigation.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { holdPageMark } from "../../utils/pageMarks";
import { useSidebar } from "./sidebar";

// Hover-intent: how long the cursor must rest on the left edge before the peek
// slides in. Keeps a quick brush past the edge from triggering it.
const SHOW_DELAY_MS = 600;
// Grace period before hiding when the cursor leaves the peek, so you don't lose
// it by cutting a corner.
const HIDE_DELAY_MS = 150;

/** Large screens only (>=1024px): the peek is a hover-intent affordance. */
const DESKTOP_LG_QUERY = "(min-width: 1024px)";

/** The window strip lies over the panel's top row: the pointer on it is still on the panel. */
const onWindowStrip = (target: EventTarget | null) => target instanceof Element && target.closest("[data-window-strip]") !== null;

function useIsDesktopLg(): boolean {
	return useSyncExternalStore(subscribe, snapshot);
}

function subscribe(onChange: () => void): () => void {
	const mediaQuery = window.matchMedia(DESKTOP_LG_QUERY);
	mediaQuery.addEventListener("change", onChange);
	return () => mediaQuery.removeEventListener("change", onChange);
}

function snapshot(): boolean {
	return window.matchMedia(DESKTOP_LG_QUERY).matches;
}

export function SidebarPeek({ children }: { children: ReactNode }) {
	const { open } = useSidebar();
	const isLgDesktop = useIsDesktopLg();
	const [visible, setVisible] = useState(false);
	const showTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
	const hideTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
	// The last move React routed through the panel (its portals, such as menus, included).
	const moveInPanel = useRef<Event | null>(null);
	const stripRef = useRef<HTMLDivElement>(null);

	const clearShow = useCallback(() => {
		if (showTimeout.current) {
			clearTimeout(showTimeout.current);
			showTimeout.current = null;
		}
	}, []);

	const clearHide = useCallback(() => {
		if (hideTimeout.current) {
			clearTimeout(hideTimeout.current);
			hideTimeout.current = null;
		}
	}, []);

	// Edge strip: arm a delayed reveal (hover intent).
	const scheduleShow = useCallback(() => {
		clearHide();
		if (visible) return;
		clearShow();
		showTimeout.current = setTimeout(() => setVisible(true), SHOW_DELAY_MS);
	}, [visible, clearHide, clearShow]);

	// Left the edge before the delay elapsed: cancel the pending reveal.
	const cancelShow = useCallback(() => {
		clearShow();
	}, [clearShow]);

	// On the peek itself: keep it open instantly (cancel any pending hide).
	const keepOpen = useCallback(() => {
		clearShow();
		clearHide();
		setVisible(true);
	}, [clearShow, clearHide]);

	const hide = useCallback(() => {
		clearShow();
		clearHide();
		hideTimeout.current = setTimeout(() => setVisible(false), HIDE_DELAY_MS);
	}, [clearShow, clearHide]);

	// The root says so, and the window strip rises over the panel (windowStrip.css) without a :has() on the page.
	useLayoutEffect(() => (visible ? holdPageMark(document.documentElement, "data-sidebar-peeking") : undefined), [visible]);

	// If the real sidebar opens, drop any pending peek state.
	useEffect(() => {
		if (open) {
			clearShow();
			clearHide();
			setVisible(false);
		}
	}, [open, clearShow, clearHide]);

	// Shown while the pointer was already elsewhere, the panel gets no leave: close it on a mouse move away.
	useEffect(() => {
		if (!visible) return;
		const away = (event: PointerEvent) => {
			if (event.pointerType !== "mouse" || hideTimeout.current) return;
			// React's root listener runs before this one on `document`, so the panel has marked its own moves.
			if (event === moveInPanel.current || stripRef.current?.contains(event.target as Node) || onWindowStrip(event.target)) return;
			hide();
		};
		document.addEventListener("pointermove", away);
		return () => document.removeEventListener("pointermove", away);
	}, [visible, hide]);

	// Clean up timers on unmount.
	useEffect(
		() => () => {
			if (showTimeout.current) clearTimeout(showTimeout.current);
			if (hideTimeout.current) clearTimeout(hideTimeout.current);
		},
		[],
	);

	if (open || !isLgDesktop) return null;

	return (
		<>
			{/* Hover strip: invisible, full-height hit area on the left edge
			    with delayed reveal. */}
			<div
				ref={stripRef}
				data-sidebar-peek-strip
				className="ib-peek-strip"
				onMouseEnter={scheduleShow}
				onMouseLeave={cancelShow}
			/>
			{/* Full-height floating sidebar panel: 300ms enter easing; reduced
			    motion, direct final geometry. inert while hidden: the panel is a
			    full sidebar copy that stays MOUNTED offscreen. */}
			<div
				data-sidebar-peek
				data-visible={visible ? "" : undefined}
				inert={!visible}
				className="ib-peek"
				onPointerMove={(event) => { moveInPanel.current = event.nativeEvent; }}
				onMouseEnter={keepOpen}
				onMouseLeave={(event) => { if (!onWindowStrip(event.relatedTarget)) hide(); }}
			>
				<div className="ib-peek-in">{children}</div>
			</div>
		</>
	);
}
