/** What agents read of the person's several Inboxes, only while there are several. */

export const INBOX_FIELD_DESCRIPTION =
  "The person keeps several Inboxes. When they name one for this new thread (as in: ask me in my Work inbox), its name. Otherwise leave it out: the thread then starts in your own Inbox. It is for this one thread. When they ask you to be in another Inbox from now on, run `plannotator inbox join <name>` in a shell instead.";
export const CARD_INBOX_DESCRIPTION = "The Inbox whose Board the card goes on. Left out: its thread's, else yours.";
export const JOIN_DESCRIPTION =
  "Join another of the person's Inboxes, so they see you there too. You stay in the ones you are in. Only when the person asks you to. Without a name: lists the Inboxes and the ones you are in.";
export const INBOX_NEW_THREAD_ONLY = "inbox is for a new thread only. This one stays where the person keeps it. Nothing was sent.";

const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(", ");

/** `after`: what the refused call did not do ("Nothing was sent."). */
export const noInboxNamed = (name: string, names: readonly string[], after: string): string => `No Inbox is named "${name}". There are: ${quoted(names)}. ${after}`;
export const INBOX_NOT_SENT = "Nothing was sent. Leave `inbox` out to send it in your own Inbox, and tell the person that name was not found.";
/** `starts`: the Inbox its new threads start in. */
export const joinedInbox = (name: string, others: readonly string[], starts: string): string => `You are in "${name}" now, and still in ${quoted(others)}. Your new threads start in "${starts}".`;
export const alreadyInInbox = (name: string, starts: string): string => `You are already in "${name}". Your new threads start in "${starts}".`;
/** `--session` with an id no agent here has. */
export const joinUnknownSession = (session: string): string =>
  `No agent here has the session "${session}". Nothing changed. Run it without --session: your shell says which agent you are. If your shell names no session, pass the id you send your messages with, or tell the person they can put you in that Inbox themselves.`;
export const inboxesListed = (inboxes: readonly { name: string; in: boolean }[]): string =>
  `The person's Inboxes: ${inboxes.map((one) => `"${one.name}"${one.in ? " (you are in it)" : ""}`).join(", ")}.`;
export const cardNotLinked = (title: string, card: string, thread: string): string =>
  `Not linked: the card "${title}" is in the "${card}" Inbox and that thread is in "${thread}". A card links threads of its own Inbox only. Make a card in "${thread}" for it.`;
