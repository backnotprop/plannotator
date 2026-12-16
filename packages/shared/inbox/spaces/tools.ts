/**
 * The space tools' names (hosted Spaces' MCP names), for the clients that must know them without loading the server:
 * `plannotator inbox call` takes them while the experimental switch `spaces` is on, and the stdio shim fills who is
 * calling. No list an agent reads names them.
 */
export const INBOX_SPACE_TOOLS = [
  "create_space",
  "send_version",
  "read_space",
  "update_state",
  "ask_question",
  "post_message",
  "add_decision",
  "put_reference",
  "remove_reference",
  "reply_to_comment",
  "finish_space",
] as const;

export type InboxSpaceTool = (typeof INBOX_SPACE_TOOLS)[number];
