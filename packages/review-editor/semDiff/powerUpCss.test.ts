/**
 * Power Up stamps every semantic band (engine or second opinion) and adds its look on top of the diff's own. The
 * connector between the panes must keep the diff's own fill: a model-linked connector was once drawn at a fifth of
 * the engine's fill (fill-opacity .2 over the diff's 15%), a ribbon too faint to see.
 */
import { expect, test } from 'bun:test';
import { powerUpCss } from './powerUpCss';

/** Every declaration Power Up gives a connector path, by property: [selector, value] pairs. */
function connectorDeclarations(css: string): Map<string, [string, string][]> {
  const found = new Map<string, [string, string][]>();
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = rule[1]!.trim();
    if (!selector.split(',').some((part) => /(^|\s)path\[data-connector-origin\]/.test(part.trim()))) continue;
    for (const declaration of rule[2]!.split(';')) {
      const at = declaration.indexOf(':');
      if (at < 0) continue;
      const property = declaration.slice(0, at).trim();
      const list = found.get(property) ?? [];
      list.push([selector, declaration.slice(at + 1).trim()]);
      found.set(property, list);
    }
  }
  return found;
}

test.each([
  ['stream', 'bars'],
  ['still', 'bars'],
  ['stream', 'classic'],
  ['still', 'none'],
] as const)('a powered connector keeps the diff\'s own fill (%s, %s)', (motion, indicators) => {
  const declarations = connectorDeclarations(powerUpCss(motion, indicators));
  // The look reaches the connectors (else this test proves nothing).
  expect(declarations.size).toBeGreaterThan(0);
  for (const property of ['fill-opacity', 'opacity']) {
    for (const [, value] of declarations.get(property) ?? []) expect(Number(value)).toBeGreaterThanOrEqual(1);
  }
  for (const [, value] of declarations.get('fill') ?? []) expect(value).not.toMatch(/transparent|none/);
});
