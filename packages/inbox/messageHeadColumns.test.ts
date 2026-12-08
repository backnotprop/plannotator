/**
 * An open message head's "in <project> · to you" follows the name (the owner, 2026-12-07: "there's just a weird big
 * space"). The head is a grid; its name column was a fixed width (118 px, or up to 288 px in a thread a named session
 * wrote in), so after "You" or a short name the third column started 100 to 270 px further on. Open, the name column
 * now hugs the name, at most the folded row's width, so a long name is cut where it was. Folded rows keep the fixed
 * column, so their snippets line up.
 *
 * Grid layout cannot be measured without a browser (tests/e2e/inbox-session-label-surfaces.spec.ts measures it), so
 * this runs the cascade over inbox.css for the head row's own selectors: for each kind of head (open or folded, in a
 * thread with or without a named session, wide or narrow), the `grid-template-columns` that wins by specificity and
 * order among the rules a wide (min-width: 561px) or narrow (max-width: 560px) thread applies.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSheet } from '../ui/scripts/build-inbox-thread-css';

type Parent = { type: string; name?: string; params?: string; parent?: Parent };

const sheet = parseSheet(readFileSync(resolve(import.meta.dir, 'inbox.css'), 'utf8'));

type Head = { open: boolean; labels: boolean; wide: boolean };

/** The classes and attributes of the head row and of its two ancestors the head rules name. */
function context(head: Head): { self: Set<string>; ancestors: Set<string>[] } {
  return {
    self: new Set(['.ib-fline', ...(head.open ? ['.ib-is-open'] : [])]),
    ancestors: [new Set(['.pn-inbox']), new Set(['.ib-pbody', ...(head.labels ? ['[data-session-labels]'] : [])])],
  };
}

/** A simple selector's compounds ("." classes and "[attr]" only), or null for anything the head rules never use. */
function compounds(selector: string): string[][] | null {
  const parts = selector.trim().split(/\s+/);
  const out: string[][] = [];
  for (const part of parts) {
    const tokens = part.match(/\.[\w-]+|\[[\w-]+\]/g) ?? [];
    if (tokens.join('') !== part) return null;
    out.push(tokens);
  }
  return out;
}

function matches(selector: string, head: Head): number | null {
  const parsed = compounds(selector);
  if (!parsed) return null;
  const { self, ancestors } = context(head);
  const last = parsed[parsed.length - 1]!;
  if (!last.includes('.ib-fline') || !last.every((t) => self.has(t))) return null;
  // Each ancestor compound must be met by an ancestor, outermost first, in order.
  let at = 0;
  for (const compound of parsed.slice(0, -1)) {
    while (at < ancestors.length && !compound.every((t) => ancestors[at]!.has(t))) at++;
    if (at === ancestors.length) return null;
    at++;
  }
  return parsed.flat().length;
}

/** Whether the rule's at-rules all hold for a thread of that width (only the thread container queries are known). */
function applies(rule: { parent?: Parent }, wide: boolean): boolean {
  for (let node = rule.parent; node && node.type !== 'root'; node = node.parent) {
    if (node.type !== 'atrule' || node.name !== 'container' || !node.params?.includes('ib-thread')) return false;
    if (/min-width:\s*561px/.test(node.params) !== wide) return false;
  }
  return true;
}

function columns(head: Head): string | null {
  let best: { spec: number; value: string } | null = null;
  sheet.walkRules((rule) => {
    if (!applies(rule, head.wide)) return;
    let value: string | null = null;
    rule.walkDecls('grid-template-columns', (decl) => void (value = decl.value));
    if (value === null) return;
    for (const selector of rule.selectors) {
      const spec = matches(selector, head);
      if (spec !== null && (!best || spec >= best.spec)) best = { spec, value };
    }
  });
  return (best as { spec: number; value: string } | null)?.value ?? null;
}

/** The second track (the name's): one track, nested parentheses kept. */
function nameTrack(value: string | null): string {
  const tracks = (value ?? '').match(/[\w-]+\((?:[^()]|\([^()]*\))*\)|\S+/g) ?? [];
  return tracks[1] ?? '';
}

for (const labels of [false, true]) {
  const thread = labels ? 'a thread a named session wrote in' : 'a thread';
  test(`${thread}, wide: an open head's name column hugs the name, never wider than the folded row's`, () => {
    const open = nameTrack(columns({ open: true, labels, wide: true }));
    const folded = nameTrack(columns({ open: false, labels, wide: true }));
    expect(folded).not.toBe('');
    // Hugs: fit-content() takes the name's own width; a fixed or minimum width would leave the gap after "You".
    expect(open).toMatch(/^fit-content\(/);
    // Capped at the folded row's column: a long name is cut where it always was, and the time keeps its place.
    expect(open).toBe(`fit-content(${folded})`);
  });

  test(`${thread}, narrow: an open head keeps the two-line layout (name and time, then "in <project> · to you")`, () => {
    // The wide rule must not outrank the narrow thread's own grid (it lives inside the wide container query).
    expect(columns({ open: true, labels, wide: false })).toBe(columns({ open: false, labels, wide: false }));
    expect(nameTrack(columns({ open: true, labels, wide: false }))).toBe('minmax(0, 1fr)');
  });
}
