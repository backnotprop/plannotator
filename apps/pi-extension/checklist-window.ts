import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";
import type { ChecklistItem } from "./generated/checklist.ts";
import { stripInlineMarkup } from "./generated/inline-markdown.ts";

export const PI_WIDGET_MAX_LINES = 10;

/** Keep the next open step in view (#1412), or the last window when all are done. */
export function checklistWindow<T extends { completed: boolean }>(
	items: readonly T[],
	maxLines: number = PI_WIDGET_MAX_LINES,
): T[] {
	if (items.length <= maxLines) return [...items];
	const next = items.findIndex((item) => !item.completed);
	const end = next === -1 ? items.length : Math.max(maxLines, next + 1);
	return items.slice(end - maxLines, end);
}

const graphemes = new Intl.Segmenter();

/** Reserve a cell for the ellipsis only if the label actually overflows. */
function fitLabel(text: string, width: number): string {
	if (width <= 0) return "";
	let cells = 0;
	let cut = 0;
	for (const { segment, index } of graphemes.segment(text)) {
		cells += stringWidth(segment);
		if (cells > width) return text.slice(0, cut).trimEnd() + "…";
		if (cells < width) cut = index + segment.length;
	}
	return text;
}

function row(theme: Theme, completed: boolean, text: string): string {
	const box = theme.fg(completed ? "success" : "muted", completed ? "☑" : "☐");
	if (!text) return box;
	return box + " " + (completed ? theme.fg("muted", theme.strikethrough(text)) : text);
}

/** Both Pi and Oh My Pi wrap string widgets after counting lines (#6739).
 * A component gets the actual panel width on every resize. Fit the plain
 * labels before applying theme escapes, leaving the approved steps intact. */
export function checklistWidget(items: ChecklistItem[], theme: Theme) {
	const labels = items.map(({ completed, text }) => ({
		completed,
		text: stripInlineMarkup(stripVTControlCharacters(text), { keepTags: true })
			// Require word boundaries for bold text so src/**/tests/**/*.ts stays intact.
			.replace(/(?<!\S)\*\*(?![\s/])([^*]+)\*\*(?=$|\s|[,.;:!?])|`([^`]+)`/g, "$1$2")
			.replace(/\s+/g, " ").trim(),
	}));
	let lastWidth: number | undefined;
	let rows: string[] = [];
	return {
		render(width: number): string[] {
			if (width === lastWidth) return rows;
			const pad = width >= 4 ? " " : "";
			rows = width <= 0 ? [] : labels.map(({ completed, text }) =>
				pad + row(theme, completed, fitLabel(text, width - pad.length - 2)),
			);
			lastWidth = width;
			return rows;
		},
		invalidate() { lastWidth = undefined; },
	};
}

/** RPC only forwards arrays of strings. */
export function checklistLines(items: ChecklistItem[], theme: Theme): string[] {
	return items.map(({ completed, text }) => row(theme, completed, text));
}
