import { cutText } from "./text-cut";

/** Use the first nonblank line of the stored, visibly escaped command on every surface.
 * A final newline terminates a line. Count blank lines that the preview skips too. */
export function inboxCommandPreview(command: string) {
  const lines = command.replace(/\n$/, "").split("\n");
  const first = lines.find((line) => line.trim())?.trimStart() ?? "(blank command)";
  const start = cutText(first, 60);
  const more = lines.length - 1;
  const hidden = more ? `+${more} ${more === 1 ? "line" : "lines"}` : "";
  return { start, hidden, summary: hidden ? `${start} · ${hidden}` : start };
}
