// The sidebar shell lives in @plannotator/ui (components/shell). The Inbox passes its own: ⌘/Ctrl+B, and the width
// remembered under its cookie.

import type { ComponentProps } from "react";
import { SidebarProvider as ShellProvider, SidebarShell as Shell, SidebarTrigger, useSidebar } from "@plannotator/ui/components/shell";
import { IN_DESKTOP, WindowStrip } from "./WindowStrip";

export { Sidebar, SidebarTrigger, useSidebar, type SidebarToggleNotice } from "@plannotator/ui/components/shell";

export function SidebarProvider(props: ComponentProps<typeof ShellProvider>) {
	return <ShellProvider toggleShortcut="b" {...props} />;
}

export function SidebarShell({ children, ...props }: ComponentProps<typeof Shell>) {
	// A browser's strip first, so Tab reaches it before the page; Desktop's after (WindowStrip).
	return (
		<Shell toggleShortcut="b" widthStorageKey="plannotator-inbox-sidebar-width" {...props}>
			{!IN_DESKTOP && <BrowserStrip />}
			{children}
			{IN_DESKTOP && <WindowStrip desktop />}
		</Shell>
	);
}

function BrowserStrip() {
	return useSidebar().isMobile ? null : <WindowStrip />;
}

/** A page header's sidebar button, a phone's only: on a computer it lives in the window strip. */
export function PhoneSidebarTrigger(props: ComponentProps<typeof SidebarTrigger>) {
	return useSidebar().isMobile ? <SidebarTrigger {...props} /> : null;
}
