// The sidebar shell lives in @plannotator/ui (components/shell). The Inbox passes its own: ⌘/Ctrl+B, and the width
// remembered under its cookie.

import type { ComponentProps } from "react";
import { SidebarProvider as ShellProvider, SidebarShell as Shell } from "@plannotator/ui/components/shell";
import { DesktopRail, IN_DESKTOP } from "./DesktopRail";
import { CHROME } from "./chromeProposal";
import { StripExtras } from "./chromeProposalParts";

export { Sidebar, SidebarTrigger, useSidebar, type SidebarToggleNotice } from "@plannotator/ui/components/shell";

export function SidebarProvider(props: ComponentProps<typeof ShellProvider>) {
	return <ShellProvider toggleShortcut="b" {...props} />;
}

export function SidebarShell({ children, ...props }: ComponentProps<typeof Shell>) {
	// Desktop's strip after the main column: Blink reads app regions in layout order, so its buttons win over a header.
	return (
		<Shell toggleShortcut="b" widthStorageKey="plannotator-inbox-sidebar-width" {...props}>
			{/* Proposal (chromeProposal.ts): the strip comes first, so Tab reaches it before the page. */}
			{CHROME && <DesktopRail tips><StripExtras /></DesktopRail>}
			{children}
			{IN_DESKTOP && <DesktopRail />}
		</Shell>
	);
}
