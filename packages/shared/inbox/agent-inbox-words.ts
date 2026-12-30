/** What agents read of the person's several Inboxes, only while there are several. The owner approved these words. */

export const INBOX_FIELD_DESCRIPTION =
  "The person keeps several Inboxes. The name of the one this new thread starts in. Leave it out unless the person named one: the thread then starts in your own Inbox.";
export const CARD_INBOX_DESCRIPTION = "The Inbox whose Board the card goes on. Left out: its thread's, else yours.";
export const JOIN_DESCRIPTION =
  "Join another of the person's Inboxes, so they see you there too. You stay in the ones you are in. Only when the person asks you to. Without a name: lists the Inboxes and the ones you are in.";
export const INBOX_NEW_THREAD_ONLY = "inbox is for a new thread only. This one stays where the person keeps it. Nothing was sent.";

const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(", ");

/** `after`: what the refused call did not do ("Nothing was sent."). */
export const noInboxNamed = (name: string, names: readonly string[], after: string): string => `No Inbox is named "${name}". There are: ${quoted(names)}. ${after}`;
export const joinedInbox = (name: string, others: readonly string[]): string => `You are in "${name}" now, and still in ${quoted(others)}.`;
export const alreadyInInbox = (name: string): string => `You are already in "${name}".`;
export const inboxesListed = (inboxes: readonly { name: string; in: boolean }[]): string =>
  `The person's Inboxes: ${inboxes.map((one) => `"${one.name}"${one.in ? " (you are in it)" : ""}`).join(", ")}.`;
export const cardNotLinked = (title: string, card: string, thread: string): string =>
  `Not linked: the card "${title}" is in the "${card}" Inbox and that thread is in "${thread}". A card links threads of its own Inbox only. Make a card in "${thread}" for it.`;
