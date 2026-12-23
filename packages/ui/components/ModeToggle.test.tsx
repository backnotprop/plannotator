import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Mode } from './themeModes';

mock.module('./ThemeProvider', () => ({
  useTheme: () => {
    const [theme, setTheme] = useState<Mode>('system');
    return { theme, setTheme };
  },
}));

import { ModeToggle } from './ModeToggle';

const hasDom = typeof document !== 'undefined';

describe.skipIf(!hasDom)('ModeToggle', () => {
  let host: HTMLDivElement;
  let root: Root;
  let outside: HTMLButtonElement;

  function trigger(): HTMLButtonElement {
    return host.querySelector<HTMLButtonElement>('button[aria-label="Toggle theme"]')!;
  }

  function option(label: string): HTMLButtonElement {
    const found = Array.from(host.querySelectorAll('button')).find(button => button.textContent === label);
    if (!found) throw new Error('Theme option did not render: ' + label);
    return found;
  }

  beforeEach(() => {
    host = document.createElement('div');
    outside = document.createElement('button');
    document.body.append(host, outside);
    root = createRoot(host);
    act(() => root.render(<ModeToggle />));
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    outside.remove();
  });

  test('exposes the disclosure and selection, restoring focus on selection', () => {
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    act(() => trigger().click());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(option('System').getAttribute('aria-pressed')).toBe('true');
    expect(option('Dark').getAttribute('aria-pressed')).toBe('false');
    option('Dark').focus();
    act(() => option('Dark').click());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger());
    act(() => trigger().click());
    expect(option('Dark').getAttribute('aria-pressed')).toBe('true');
  });

  test('handles Escape inside the disclosure without closing its parent', () => {
    const parentEscape = mock(() => {});
    document.addEventListener('keydown', parentEscape);
    try {
      act(() => trigger().click());
      const dark = option('Dark');
      dark.focus();
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      act(() => { dark.dispatchEvent(tab); });
      expect(tab.defaultPrevented).toBe(false);
      parentEscape.mockClear();
      act(() => { dark.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
      expect(parentEscape).not.toHaveBeenCalled();
      expect(trigger().getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger());
    } finally {
      document.removeEventListener('keydown', parentEscape);
    }
  });

  test('does not steal focus on pointer dismissal', () => {
    act(() => trigger().click());
    outside.focus();
    act(() => { outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(outside);
  });
});
