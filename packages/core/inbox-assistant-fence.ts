/**
 * The fence around the words the person's assistant passed on (server inbox-assistant-relay.ts), as every wake carries
 * them: the Inbox's own start and end lines, each with the same short tag (the last characters of the note's id, whose
 * random part nobody knows when the words are written, so the words can never hold their own end line), and the words
 * between them with every line started by "> ", so no line of theirs stands at the start of a line where a wake's own
 * header, thread line or answers heading would. Line breaks of every kind are made `\n` first, and invisible and
 * direction-changing characters are dropped, so a line cannot hide a break or turn round on screen.
 *
 * Here in core so the paired cloud agent's wake (inbox-cloud.ts) closes the fence when it cuts a long wake, as the
 * Codex wake does (server inbox-codex-wake.ts).
 */

const START_WORDS = "Start of the words the assistant passed on";
const END_WORDS = "End of the words the assistant passed on";

/** The fence's tag for a note: the last eight characters of its id (a ULID's random part). */
export const assistantRelayFenceTag = (id: string): string => id.replace(/[^0-9A-Za-z]/g, "").slice(-8) || "00000000";

export const assistantRelayFenceStart = (tag: string): string => `----- ${START_WORDS} [${tag}] -----`;
export const assistantRelayFenceEnd = (tag: string): string => `----- ${END_WORDS} [${tag}] -----`;

/** Characters by code point, so this source holds none of them literally. */
const ch = (...codes: number[]): string => String.fromCharCode(...codes);
const range = (from: number, to: number): string => `${ch(from)}-${ch(to)}`;

/** Every line break a reader might honour: CRLF, a lone CR, LINE SEPARATOR, PARAGRAPH SEPARATOR, NEXT LINE. */
const LINE_BREAKS = new RegExp(`${ch(13, 10)}|[${ch(13, 0x0b, 0x0c, 0x1c, 0x1d, 0x1e, 0x2028, 0x2029, 0x85)}]`, "g");

/** Unicode tag characters: invisible to the person in the window, read by an agent as text. */
const TAG_CHARS = /[\u{E0000}-\u{E007F}]/gu;

/** Zero-width characters, the BOM, and the marks and controls that change text direction. */
const INVISIBLE = new RegExp(`[${range(0x200b, 0x200f)}${range(0x202a, 0x202e)}${range(0x2060, 0x2064)}${range(0x2066, 0x2069)}${ch(0xfeff, 0x061c, 0x180e)}]`, "g");

/** The words as a wake carries them: between the fence lines of this note, each line started by "> ". */
export function assistantRelayFenced(body: string, id: string): string {
  const tag = assistantRelayFenceTag(id);
  const lines = body.replace(LINE_BREAKS, "\n").replace(INVISIBLE, "").replace(TAG_CHARS, "").split("\n").map((line) => `> ${line}`);
  return [assistantRelayFenceStart(tag), ...lines, assistantRelayFenceEnd(tag)].join("\n");
}

const START_LINE = /^----- Start of the words the assistant passed on \[([0-9A-Za-z]+)\] -----$/gm;

/** The longest end line, with its line break: what a cut keeps room for when it may have to close a fence. */
export const ASSISTANT_RELAY_FENCE_END_ROOM = assistantRelayFenceEnd("00000000").length + 1;

/** Whether a text holds a fence's start line. */
export const hasAssistantRelayFence = (text: string): boolean => new RegExp(START_LINE.source, "m").test(text);

/**
 * A wake cut short: when it stops inside a fence, the end line is put back after the words kept (a last line cut in
 * half stays when it is the words', "> …"; a half of the Inbox's own end line goes), so nothing after the cut is ever
 * read as still inside, or outside, the words. Unchanged when no fence is left open.
 */
export function closeAssistantRelayFence(text: string): string {
  let tag: string | null = null;
  let after = -1;
  for (const match of text.matchAll(START_LINE)) {
    tag = match[1]!;
    after = match.index! + match[0].length;
  }
  if (tag === null) return text;
  const end = assistantRelayFenceEnd(tag);
  if (text.indexOf(`\n${end}`, after) >= 0) return text;
  const lastBreak = text.lastIndexOf("\n");
  const kept = lastBreak >= after && !text.slice(lastBreak + 1).startsWith(">") ? text.slice(0, lastBreak) : text;
  return `${kept}\n${end}`;
}
