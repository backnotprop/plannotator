/**
 * Settings → Experimental's row for comments that stay after Send. What would regress: the row missing for an Inbox
 * that reports the switch, drawn for one that does not, or a switch that stays free while the env var decides it.
 */
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { PersistentCommentsRows } from './PersistentCommentsRows';

const noop = () => {};

describe('PersistentCommentsRows', () => {
  test('drawn only for an Inbox that reports the switch, and with a saver', () => {
    expect(renderToStaticMarkup(<PersistentCommentsRows experimental={{}} onToggle={noop} />)).toBe('');
    expect(renderToStaticMarkup(<PersistentCommentsRows experimental={{ persistent_comments: { on: false, env: null } }} />)).toBe('');
    const row = renderToStaticMarkup(<PersistentCommentsRows experimental={{ persistent_comments: { on: true, env: null } }} onToggle={noop} />);
    expect(row).toContain('Comments stay after Send');
    expect(row).toContain('aria-checked="true"');
    expect(row).not.toContain('disabled');
  });

  test('the env var decides: said in the row, and the switch is locked', () => {
    const row = renderToStaticMarkup(<PersistentCommentsRows experimental={{ persistent_comments: { on: false, env: false } }} onToggle={noop} />);
    expect(row).toContain('PLANNOTATOR_EXPERIMENTAL turns it off.');
    expect(row).toContain('disabled');
  });

  test("Live mode by default shows only while comments stay after Send is on, and saves its own switch", () => {
    const off = renderToStaticMarkup(<PersistentCommentsRows experimental={{ persistent_comments: { on: false, env: null }, review_live_mode: { on: false, env: null } }} onToggle={noop} />);
    expect(off).not.toContain('Live mode by default');
    const on = renderToStaticMarkup(<PersistentCommentsRows experimental={{ persistent_comments: { on: true, env: null }, review_live_mode: { on: true, env: null } }} onToggle={noop} />);
    expect(on).toContain('Live mode by default');
    expect(on.match(/aria-checked="true"/g)).toHaveLength(2);
  });
});
