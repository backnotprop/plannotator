// The sidebar shell lives in @plannotator/ui (components/shell). The Inbox passes its own: ⌘/Ctrl+B, and the width
// remembered under its cookie.

import type { ComponentProps } from "react";
import { SidebarProvider as ShellProvider, SidebarShell as Shell } from "@plannotator/ui/components/shell";

export { Sidebar, SidebarTrigger, useSidebar, type SidebarToggleNotice } from "@plannotator/ui/components/shell";

export function SidebarProvider(props: ComponentProps<typeof ShellProvider>) {
	return <ShellProvider toggleShortcut="b" {...props} />;
}

export function SidebarShell(props: ComponentProps<typeof Shell>) {
	return <Shell toggleShortcut="b" widthStorageKey="plannotator-inbox-sidebar-width" {...props} />;
}
