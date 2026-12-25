/**
 * Settings → Display → Wrap long code lines (#6138): off ('scroll') by default,
 * toggling updates `codeOverflow` in the store (synced as `displayOptions.codeOverflow`),
 * offered in plan and annotate modes when `showDocumentTextSize` is enabled, and
 * hidden when a host does not opt in.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Settings } from './Settings';
import { configStore } from '../config';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;

function AppHarness(props: { mode: 'plan' | 'annotate'; show: boolean }) {
  return (
    <Settings
      taterMode={false}
      onTaterModeChange={() => {}}
      mode={props.mode}
      annotateParity={props.mode === 'annotate'}
      showDocumentTextSize={props.show}
      externalOpen
    />
  );
}

async function mount(mode: 'plan' | 'annotate', show = true) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(<AppHarness mode={mode} show={show} />));
  const tab = Array.from(document.querySelectorAll<HTMLButtonElement>('nav.hidden button'))
    .find((b) => b.textContent?.trim() === 'Display');
  if (!tab) throw new Error('Display tab did not render');
  await act(async () => tab.click());
}

function row(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-code-overflow-setting]');
}

function toggle(): HTMLButtonElement {
  const button = row()?.querySelector<HTMLButtonElement>('[role="switch"]');
  if (!button) throw new Error('Wrap long code lines switch did not render');
  return button;
}

describe.if(hasDom)('Settings → Display → Wrap long code lines', () => {
  afterEach(async () => {
    const mounted = root;
    if (mounted) await act(async () => mounted.unmount());
    root = null;
    host?.remove();
    host = null;
    configStore.set('codeOverflow', 'scroll');
    document.body.replaceChildren();
  });

  test('defaults to scroll; toggling switches between wrap and scroll', async () => {
    configStore.set('codeOverflow', 'scroll');
    await mount('annotate');
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    await act(async () => toggle().click());
    expect(configStore.get('codeOverflow')).toBe('wrap');
    expect(toggle().getAttribute('aria-checked')).toBe('true');

    await act(async () => toggle().click());
    expect(configStore.get('codeOverflow')).toBe('scroll');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });

  test('hidden when a host does not opt in', async () => {
    await mount('plan', false);
    expect(row()).toBeNull();
  });
});
