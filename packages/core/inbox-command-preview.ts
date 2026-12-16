import { inboxMaskCredentials } from "./inbox-command-mask";
import { cutText } from "./text-cut";

/** Never lead with a shell comment. The single final newline is a terminator.
 * Count all other lines, including blanks and comments before the command; a blank command has none to count.
 * Credentials on the chosen line are hidden before any length cut, wherever the preview is shown. */
export function inboxCommandPreview(command: string, mask: (line: string) => string = inboxMaskCredentials) {
  const lines = command.replace(/\n$/, "").split("\n");
  const first = lines.find((line) => !/^\s*(?:#|$)/.test(line))?.trimStart();
  const start = first ? cutText(mask(first), 60) : command.trim() ? "(comments only)" : "(blank command)";
  const more = command.trim() ? lines.length - (first ? 1 : 0) : 0;
  const hidden = more ? `+${more} ${more === 1 ? "line" : "lines"}` : "";
  return { start, hidden, summary: hidden ? `${start} · ${hidden}` : start };
}
