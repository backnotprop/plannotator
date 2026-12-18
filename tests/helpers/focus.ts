/**
 * Focus assertions for DOM tests: compare focus through these, never with
 * `expect(document.activeElement).toBe(el)`. When that fails, Bun prints both
 * elements whole, with React's fiber graph hanging off them: one failure once
 * printed 2.9 million lines and ran a CI job past its time limit. These fail
 * with one short line that names what had focus and what should have.
 * tests/focus-assertions.test.ts holds every test file to them.
 *
 * Find the element you expect by role, accessible name, label, text or a
 * stable data attribute, not by a structural selector (`.a > h1`,
 * `:nth-child`): a harmless markup move must not fail a focus test.
 */

const MAX_NAME = 40;

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_NAME ? `${flat.slice(0, MAX_NAME - 1)}…` : flat;
}

function accessibleName(el: Element): string {
  const labelled = el.getAttribute("aria-labelledby");
  if (labelled) {
    const text = labelled
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
    if (text.trim()) return clip(text);
  }
  for (const attr of ["aria-label", "title", "placeholder", "alt", "name"]) {
    const value = el.getAttribute(attr);
    if (value?.trim()) return clip(value);
  }
  return clip(el.textContent ?? "");
}

/** One short line for an element: tag, role, a stable id or data attribute, and its accessible name. */
export function focusName(el: Element | null | undefined): string {
  if (!el) return "nothing";
  if (el === el.ownerDocument.body) return "the page body";
  const parts = [el.tagName.toLowerCase()];
  const role = el.getAttribute("role");
  if (role) parts.push(`role=${role}`);
  if (el.id) parts.push(`#${el.id}`);
  const testId = el.getAttribute("data-testid");
  if (testId) parts.push(`data-testid=${testId}`);
  const name = accessibleName(el);
  return name ? `<${parts.join(" ")}> "${name}"` : `<${parts.join(" ")}>`;
}

/** The focused element of the document or shadow root `el` lives in (the main document when `el` is missing). */
function activeIn(el: Element | null | undefined): Element | null {
  const root = el?.getRootNode() as Document | ShadowRoot | undefined;
  if (root && "activeElement" in root) return root.activeElement;
  return (el?.ownerDocument ?? globalThis.document)?.activeElement ?? null;
}

/** Fails, in one line, unless `el` has focus. `what` names it in the failure ("the reply box"). */
export function expectFocusOn(el: Element | null | undefined, what?: string): void {
  const active = activeIn(el);
  if (!el) throw new Error(`focus: expected ${what ?? "an element"}, but it was not found; focus is on ${focusName(active)}`);
  if (active !== el) throw new Error(`focus: expected ${what ?? focusName(el)}, but focus is on ${focusName(active)}`);
}

/** Fails, in one line, if `el` has focus. */
export function expectFocusNotOn(el: Element | null | undefined, what?: string): void {
  if (el && activeIn(el) === el) throw new Error(`focus: expected focus off ${what ?? focusName(el)}, but it is there`);
}

/** Fails, in one line, unless focus is on `container` or inside it. */
export function expectFocusWithin(container: Element | null | undefined, what?: string): void {
  const active = activeIn(container);
  if (!container) throw new Error(`focus: expected focus inside ${what ?? "an element"}, but it was not found; focus is on ${focusName(active)}`);
  if (!active || !container.contains(active)) {
    throw new Error(`focus: expected focus inside ${what ?? focusName(container)}, but focus is on ${focusName(active)}`);
  }
}
