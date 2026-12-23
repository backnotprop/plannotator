import { INBOX_SPACE_TOOLS } from "./spaces/tools";

/** Only these tools record an author and accept agent_name. Other strict schemas can still take agent_session and agent_host. */
export const AUTHOR_TOOLS = new Set(["send_message", "submit_guide", "card", "steps", "thread_pulls", "routine", ...INBOX_SPACE_TOOLS]);
