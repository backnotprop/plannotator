/** The chat's room beside the Threads pane: a widened pane never takes it. */
export const COORDINATOR_CHAT_MIN = 480;
/** The Threads pane's narrowest: the width it had before it was resizable. */
export const THREADS_PANEL_MIN = 360;
/** Minimum available width for 480 px of chat alongside a 360 px Threads pane. */
export const COORDINATOR_SPLIT = COORDINATOR_CHAT_MIN + THREADS_PANEL_MIN;
