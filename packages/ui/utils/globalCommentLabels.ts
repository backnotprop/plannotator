/**
 * The words for a whole-page ("global") comment, which a host app may replace
 * (`configurePlannotatorUI({ globalCommentLabels })`).
 *
 * A host passes final, already-translated text; ui shows it as given. Every
 * key is optional, and a missing key, an empty string or one of only spaces
 * keeps today's words. Default: none, so every surface renders exactly as
 * before. Plannotator's own apps and the Inbox pass nothing. Read at each
 * render, so a mounted surface shows the new words on its next render.
 *
 * - `type`: the type word, "Global": the annotation card's chip (panel card,
 *   AnnotationCard, the contents rail's mark card) and the start of a
 *   contents-rail mark's accessible name.
 * - `label`: the comment's name, "Global comment" / "Global Comment": the
 *   Viewer toolbar button's words, the comment box's heading (popover, dialog
 *   and card) and the box's accessible name (`aria-label`).
 * - `addTitle`: "Add global comment": the hover title of the toolbar button
 *   (Viewer and HtmlViewer).
 * - `placeholder`: "Add a global comment…" / "Add a global comment...": the
 *   empty comment box's placeholder (card, popover and dialog).
 *
 * Export and agent-facing text (the feedback export's "General feedback",
 * the agent instructions) never read these.
 */
export interface GlobalCommentLabels {
  type?: string;
  label?: string;
  addTitle?: string;
  placeholder?: string;
}

let labels: GlobalCommentLabels = {};

export function setGlobalCommentLabels(next: GlobalCommentLabels | null): void {
  labels = next ? { ...next } : {};
}

export function resetGlobalCommentLabels(): void {
  labels = {};
}

function chosen(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/** The host's word for `key`, else `fallback` (today's words at that place). */
export function globalCommentLabel(key: keyof GlobalCommentLabels, fallback: string): string {
  return chosen(labels[key]) ?? fallback;
}

/** Whether the host replaced `key`'s words. */
export function hasGlobalCommentLabel(key: keyof GlobalCommentLabels): boolean {
  return chosen(labels[key]) !== null;
}
