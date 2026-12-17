import { cutText } from "./text-cut";

/** Never lead with a shell comment. The single final newline is a terminator.
 * Count all other lines, including blanks and comments before the command.
 * Phone titles mask credentials on the chosen line before any length cut. */
export function inboxCommandPreview(command: string, mask?: (line: string) => string) {
  const lines = command.replace(/\n$/, "").split("\n");
  const first = lines.find((line) => !/^\s*(?:#|$)/.test(line))?.trimStart();
  const start = first ? cutText(mask ? mask(first) : first, 60) : command.trim() ? "(comments only)" : "(blank command)";
  const more = lines.length - (first ? 1 : 0);
  const hidden = more ? `+${more} ${more === 1 ? "line" : "lines"}` : "";
  return { start, hidden, summary: hidden ? `${start} · ${hidden}` : start };
}
