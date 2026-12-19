// The sidebar shell lives in @plannotator/ui (components/shell). The Inbox passes its own: ⌘/Ctrl+B, and the width
// remembered under its cookie.

import type { ComponentProps } from "react";
import { SidebarProvider as ShellProvider, SidebarShell as Shell } from "@plannotator/ui/components/shell";
import { SidebarTrigger as ShellTrigger } from "@plannotator/ui/components/shell";
import { DesktopRail, HistoryButtons, IN_DESKTOP } from "./DesktopRail";
import { CHROME } from "./chromeProposal";

export { Sidebar, useSidebar, type SidebarToggleNotice } from "@plannotator/ui/components/shell";

/** A page header's sidebar button. Proposal c (chromeProposal.ts): Back and Forward follow it in the header. */
export function SidebarTrigger(props: ComponentProps<typeof ShellTrigger>) {
	if (CHROME !== "c") return <ShellTrigger {...props} />;
	return (
		<>
			<ShellTrigger {...props} />
			<span className="ib-hnav" data-header-nav="">
				<HistoryButtons tips />
			</span>
		</>
	);
}

export function SidebarProvider(props: ComponentProps<typeof ShellProvider>) {
	return <ShellProvider toggleShortcut="b" {...props} />;
}

export function SidebarShell({ children, ...props }: ComponentProps<typeof Shell>) {
	// Desktop's strip after the main column: Blink reads app regions in layout order, so its buttons win over a header.
	return (
		<Shell toggleShortcut="b" widthStorageKey="plannotator-inbox-sidebar-width" {...props}>
			{children}
			{IN_DESKTOP ? <DesktopRail /> : (CHROME === "a" || CHROME === "b") && <DesktopRail nav={CHROME === "b"} tips />}
		</Shell>
	);
}
