// The sidebar shell lives in @plannotator/ui (components/shell). The Inbox passes its own: ⌘/Ctrl+B, and the width
// remembered under its cookie.

import { useSyncExternalStore, type ComponentProps } from "react";
import { SidebarProvider as ShellProvider, SidebarShell as Shell, SidebarTrigger, useSidebar } from "@plannotator/ui/components/shell";
import { IN_DESKTOP, WindowStrip } from "./WindowStrip";

export { Sidebar, SidebarTrigger, useSidebar, type SidebarToggleNotice } from "@plannotator/ui/components/shell";

export function SidebarProvider(props: ComponentProps<typeof ShellProvider>) {
	return <ShellProvider toggleShortcut="b" {...props} />;
}

export function SidebarShell({ children, ...props }: ComponentProps<typeof Shell>) {
	// A browser's strip first, before the sidebar, so Tab reaches it before the sidebar and the page. Under a host's window
	// buttons it goes after the page instead, as Desktop's does: Blink reads app regions in layout order, so a later
	// header's drag would take its clicks.
	const hosted = useSyncExternalStore(watchHost, readHost, () => false);
	return (
		<Shell toggleShortcut="b" widthStorageKey="plannotator-inbox-sidebar-width" lead={!IN_DESKTOP && !hosted && <BrowserStrip />} {...props}>
			{children}
			{IN_DESKTOP ? <WindowStrip desktop /> : hosted && <BrowserStrip />}
		</Shell>
	);
}

/** A host draws the window's buttons over the page (inbox-window.md "Window controls"): its variable is set, in a sheet or inline. */
const readHost = () => getComputedStyle(document.documentElement).getPropertyValue("--pn-window-controls-height").trim() !== "";

function watchHost(onChange: () => void): () => void {
	const watch = new MutationObserver(onChange);
	watch.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
	watch.observe(document.head, { childList: true });
	return () => watch.disconnect();
}

function BrowserStrip() {
	return useSidebar().isMobile ? null : <WindowStrip />;
}

/** A page header's sidebar button, a phone's only: on a computer it lives in the window strip. */
export function PhoneSidebarTrigger(props: ComponentProps<typeof SidebarTrigger>) {
	return useSidebar().isMobile ? <SidebarTrigger {...props} /> : null;
}
