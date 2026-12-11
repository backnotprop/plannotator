/**
 * Generate `@plannotator/ui/styles.scoped.css` from the built `styles.css` (run after `build:css`).
 * The same rules, kept to the UI's own elements, for a host page with its own look:
 * - Every rule outside the utilities layer (preflight, theme defaults, component and print rules), and every
 *   print rule, matches only inside a scope root.
 * - Rules on the page itself (`html`, `body`, `:root`) land on the scope roots instead, in the base layer so
 *   the UI's utilities still win. Portal roots take only their type, colour and tokens; the rest goes on `.pn-ui`.
 * - Theme tokens (`:root`, `.theme-*`, `.light`) are defined on the scope roots, not on `<html>`.
 * Scope roots: `.pn-ui` (the element the host wraps the UI in) and `[data-pn-portal]` (the UI's own portals
 * into `<body>`). `:where()` adds no specificity, so the cascade inside is unchanged.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss, { type AtRule, type Container, type Rule } from "postcss";

export const SCOPE_CLASS = "pn-ui";
/** Layers this relies on: page rules move into `base`; `utilities` stays as is. */
export const LAYERS = { base: "base", utilities: "utilities" };
const ROOTS = [`.${SCOPE_CLASS}`, "[data-pn-portal]"];
const AT_ROOT = `:where(${ROOTS.join(",")})`;
const IN_SCOPE = `:where(${ROOTS.flatMap((root) => [root, `${root} *`]).join(",")})`;
const PAGE = /^(?:html|body|:root|:host)(?![\w-])/;
const THEME = /^\.(?:theme-[\w-]+|light)(?![\w-])/;
/** From the first pseudo-element to the end (a pseudo-class may follow it, as in `::-webkit-scrollbar-thumb:hover`). */
const PSEUDO_ELEMENT = /(?<!\\)(?:::[\w-]+|:(?:before|after|first-line|first-letter)(?![\w-])).*$/;
/** What a page rule gives a portal root: what it needs to look like the UI, and nothing that lays out the popup. */
const FOR_PORTALS = /^(?:--|font|color$|line-height$|(?:-moz-)?tab-size$|-webkit-(?:text-size-adjust|tap-highlight-color)$)/;

/** Top-level compounds and combinators of a selector (nothing inside `()` or `[]` splits). */
function compounds(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of selector) {
    if (ch === "(" || ch === "[") depth++;
    if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (current) out.push(current);
      current = "";
      if (ch !== " ") out.push(ch);
      continue;
    }
    current += ch;
  }
  if (current) out.push(current);
  return out;
}

/** The selector with its subject kept inside a scope root. */
function scopeSubject(parts: string[]): string {
  const last = parts[parts.length - 1]!;
  const pseudo = last.match(PSEUDO_ELEMENT)?.[0] ?? "";
  const head = last.slice(0, last.length - pseudo.length).replace(/^\*$/, "");
  return [...parts.slice(0, -1), `${head}${IN_SCOPE}${pseudo}`].join(" ");
}

type Scoped = { selectors: string[]; rootOnly?: string[] };

export function scopeSelector(selector: string, onlyTokens: boolean): Scoped {
  const parts = compounds(selector);
  let lead = 0;
  while (lead < parts.length && (PAGE.test(parts[lead]!) || (onlyTokens && THEME.test(parts[lead]!)))) {
    lead++;
  }
  if (lead > 0 && lead >= parts.length) {
    if (onlyTokens) {
      // Tokens: on a theme-classed element inside the scope as before, and on every scope root under <html>'s classes.
      return { selectors: PAGE.test(parts[parts.length - 1]!) ? [`${selector} ${AT_ROOT}`] : [scopeSubject(parts), `${selector} ${AT_ROOT}`] };
    }
    const last = parts[parts.length - 1]!.replace(PAGE, "");
    const before = parts.slice(0, -1);
    return {
      selectors: [[...before, `${AT_ROOT}${last}`].join(" ")],
      rootOnly: [[...before, `:where(.${SCOPE_CLASS})${last}`].join(" ")],
    };
  }
  return { selectors: [[...parts.slice(0, lead), scopeSubject(parts.slice(lead))].join(" ")] };
}

function scopeRule(rule: Rule) {
  let layer: string | null = null;
  let print = false;
  for (let p = rule.parent; p && p.type === "atrule"; p = p.parent) {
    const { name, params } = p as AtRule;
    if (name === "layer") layer ??= params;
    if (name === "media" && /\bprint\b/.test(params)) print = true;
  }
  if (layer === LAYERS.utilities && !print) return;
  const decls = rule.nodes.filter((n) => n.type === "decl");
  const onlyTokens = decls.length > 0 && decls.every((d) => d.prop.startsWith("--"));
  const results = rule.selectors.map((s) => scopeSelector(s, onlyTokens));
  const elements = [...new Set(results.filter((r) => !r.rootOnly).flatMap((r) => r.selectors))];
  const page = results.filter((r) => r.rootOnly);
  if (page.length === 0) {
    rule.selectors = elements;
    return;
  }
  if (elements.length > 0) rule.before(rule.clone({ selectors: elements }));
  // A rule on the page: type, colour and tokens on every scope root, everything else on the wrapper only, in the base layer.
  const replacement: Rule[] = [];
  for (const [selectors, keep] of [
    [page.flatMap((r) => r.selectors), true],
    [page.flatMap((r) => r.rootOnly!), false],
  ] as const) {
    if (!decls.some((d) => FOR_PORTALS.test(d.prop) === keep)) continue;
    const part = rule.clone({ selectors: [...new Set(selectors)] });
    part.each((n) => void (n.type === "decl" && FOR_PORTALS.test(n.prop) !== keep && n.remove()));
    replacement.push(part);
  }
  rule.replaceWith(layer ? replacement : postcss.atRule({ name: "layer", params: LAYERS.base, nodes: replacement }));
}

/** The scoped sheet for a built `styles.css`. Pure and deterministic. */
export function renderScopedCss(css: string): string {
  const root = postcss.parse(css);
  root.walkAtRules("page", (rule) => void rule.remove());
  const rules: Rule[] = [];
  root.walkRules((rule) => {
    const parent = rule.parent as Container & { name?: string };
    if (parent.type === "atrule" && parent.name?.endsWith("keyframes")) return;
    rules.push(rule);
  });
  rules.forEach(scopeRule);
  return root.toString();
}

if (import.meta.main) {
  const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const css = renderScopedCss(readFileSync(resolve(uiDir, "styles.css"), "utf8"));
  writeFileSync(resolve(uiDir, "styles.scoped.css"), css, "utf8");
  console.log(`wrote styles.scoped.css (${css.length} chars)`);
}
