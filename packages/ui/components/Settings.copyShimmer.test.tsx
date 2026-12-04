/**
 * Settings' "Copy shimmer" switch: on by default in plan review / annotate's
 * Display tab and in code review's General tab (code review has no Display),
 * one place per app, none where the host has no shimmer (the share portal),
 * and a flip writes the config store, which the shimmer follows without a
 * reload.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Settings } from './Settings';
import { configStore } from '../config';
import { getCopyShimmer, resetCopyShimmer, setCopyShimmer } from '../utils/copyShimmer';
import { followCopyShimmerSetting } from '../utils/copyShimmerSetting';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;
const stops: Array<() => void> = [];

async function mount(mode: 'plan' | 'annotate' | 'review', tabLabel: string) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <Settings taterMode={false} onTaterModeChange={() => {}} mode={mode} annotateParity={mode === 'annotate'} externalOpen />,
    ),
  );
  const tab = Array.from(document.querySelectorAll<HTMLButtonElement>('nav.hidden button')).find((b) => b.textContent?.trim() === tabLabel);
  if (!tab) throw new Error(`${tabLabel} tab did not render`);
  await act(async () => tab.click());
}

async function unmount() {
  const mounted = root;
  if (mounted) await act(async () => mounted.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.replaceChildren();
}

const toggle = () => document.querySelector<HTMLButtonElement>('[data-copy-shimmer-setting] [role="switch"]');

describe.if(hasDom)('Settings → Copy shimmer', () => {
  beforeAll(() => {
    // A page on localhost, as Plannotator is served: about:blank keeps no readable cookies.
    (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
  });

  afterEach(async () => {
    await unmount();
    while (stops.length) stops.pop()!();
    configStore.set('copyShimmer', true);
    resetCopyShimmer();
  });

  test('plan review: on by default in Display; off turns the shimmer off at once, and back on', async () => {
    configStore.set('copyShimmer', true);
    setCopyShimmer(true);
    stops.push(followCopyShimmerSetting());
    await mount('plan', 'Display');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');

    await act(async () => toggle()!.click());
    expect(configStore.get('copyShimmer')).toBe(false);
    expect(document.cookie).toContain('plannotator-copy-shimmer=false');
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    expect(getCopyShimmer()).toBe(false);

    await act(async () => toggle()!.click());
    expect(configStore.get('copyShimmer')).toBe(true);
    expect(getCopyShimmer()).toBe(true);
  });

  test('annotate has it in Display; plan review has it only there, not in General', async () => {
    setCopyShimmer(true);
    await mount('annotate', 'Display');
    expect(toggle()).not.toBeNull();
    await unmount();
    await mount('plan', 'General');
    expect(toggle()).toBeNull();
  });

  test('code review: in General, writing the same setting', async () => {
    setCopyShimmer(true);
    await mount('review', 'General');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await act(async () => toggle()!.click());
    expect(configStore.get('copyShimmer')).toBe(false);
  });

  test('a host without the shimmer (the share portal) shows no switch that would do nothing', async () => {
    await mount('plan', 'Display');
    expect(toggle()).toBeNull();
    await unmount();
    await mount('review', 'General');
    expect(toggle()).toBeNull();
  });
});
