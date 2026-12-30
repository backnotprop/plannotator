/**
 * What a running command asks of the person, read from its output (the window's run line, parts/RunBlocks):
 *
 * - a page to open (a sign-in or a device page): the last http(s) address printed on or after a line that says to
 *   open, visit or authorize, or that it opened the browser itself; with the code to type there when it printed one
 *   (a device flow's `ABCD-1234`);
 * - a question waiting for typing (the run says `waiting_for_input`): its last, unfinished line, and whether it asks
 *   for a password or a token (the field is then masked, and the value is hidden in the output).
 *
 * Read only; nothing is guessed when the words are not there.
 */

export interface InboxRunLink {
  url: string;
  host: string;
  /** "Open the sign-in page" or "Open the page". */
  label: string;
  /** It said it opened the browser itself: the window says so instead of asking for a press. */
  opened: boolean;
  /** A code to type on that page, when it printed one. */
  code: string | null;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+/g;
const ASKS_TO_OPEN_RE = /\b(open|opening|opened|visit|go to|navigate to|browse to|authori[sz]e|log ?in at|sign ?in at|continue in your (web )?browser|in your browser)\b/i;
// "Opening your browser…", "Opened it in your browser": it did; "by opening this URL in your browser" asks the person.
const OPENED_ITSELF_RE = /\b(opened|launched)\b[^.\n]*\bbrowser\b|^\W*(opening|launching)\b[^.\n]*\bbrowser\b|\bbrowser (has been|was) opened\b/i;
const SIGN_IN_RE = /\b(sign[- ]?in|log[- ]?in|login|authori[sz]|oauth|auth|device|verif|token)/i;
const CODE_RE = /\bcode\b[^A-Za-z0-9\n]{0,12}([A-Z0-9]{4,8}(?:-[A-Z0-9]{4,8})+)\b/i;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"]);

/** The page the command asks the person to open, from its kept lines and the line still being written. */
export function inboxRunLink(lines: readonly string[], partial = ""): InboxRunLink | null {
  const all = partial === "" ? lines : [...lines, partial];
  // A long address a tool wrapped over lines is one address again: a line that is only address characters, right
  // after the line an address ends, goes on it.
  let found: { url: string; at: number } | null = null;
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!;
    const urls = line.match(URL_RE);
    if (!urls) continue;
    const before = i > 0 ? all[i - 1]! : "";
    if (!ASKS_TO_OPEN_RE.test(line) && !ASKS_TO_OPEN_RE.test(before)) continue;
    let url = urls[urls.length - 1]!;
    let j = i + 1;
    while (j < all.length && line.trimEnd().endsWith(url) && /^[A-Za-z0-9%&=_.~:/?#+-]{8,}$/.test(all[j]!.trim())) url += all[j++]!.trim();
    found = { url: url.replace(/(?<![.,;:])[.,;:]+$/, ""), at: i };
  }
  if (!found) return null;
  let parsed: URL;
  try {
    parsed = new URL(found.url);
  } catch {
    return null;
  }
  if (LOCAL_HOSTS.has(parsed.hostname)) return null;
  const near = all.slice(Math.max(0, found.at - 3), found.at + 4).join("\n");
  const opened = all.slice(Math.max(0, found.at - 1)).some((line) => OPENED_ITSELF_RE.test(line));
  return {
    url: parsed.href,
    host: parsed.host,
    label: SIGN_IN_RE.test(near) || SIGN_IN_RE.test(parsed.pathname) ? "Open the sign-in page" : "Open the page",
    opened,
    code: all.slice(Math.max(0, found.at - 4), found.at + 5).join("\n").match(CODE_RE)?.[1] ?? null,
  };
}

export interface InboxRunQuestion {
  /** The question as the command wrote it (its last, unfinished line). */
  text: string;
  /** It asks for a password, passphrase, token or key: the field is masked and the value hidden everywhere. */
  secret: boolean;
}

const SECRET_ASK_RE = /pass(word|phrase|code)?\b|\btoken\b|\bsecret\b|api[ _-]?key|\bpin\b|\botp\b|one-time/i;

/** The question a run waits on, when it waits for typing: its unfinished line, else its last line. */
export function inboxRunQuestion(run: { waiting_for_input: boolean; partial: string; lines: readonly string[] }): InboxRunQuestion | null {
  if (!run.waiting_for_input) return null;
  const text = (run.partial.trim() || run.lines[run.lines.length - 1]?.trim() || "").slice(-200);
  if (text === "") return null;
  return { text, secret: SECRET_ASK_RE.test(text) };
}

/** The most a typed answer may hold: one line. */
export const INBOX_RUN_INPUT_MAX = 4_096;
