/**
 * Settings → General → Write plans as HTML: shown in Pi plan reviews only.
 * Turning it on saves `displayOptions.planFormat: "html"` to the server
 * config, which the Pi planning prompt reads; turning it off saves "markdown".
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Settings } from './Settings';
import { configStore } from '../config';
import { resetStorageBackend, setStorageBackend } from '../utils/storage';
import type { Origin } from '@plannotator/core/agents';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

async function mount(origin: Origin, mode: 'plan' | 'annotate' = 'plan') {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root?.render(
    <Settings taterMode={false} onTaterModeChange={() => {}} origin={origin} mode={mode} externalOpen />,
  ));
}

const row = () => document.querySelector<HTMLElement>('[data-plan-format-setting]');

describe.if(hasDom)('Settings → Write plans as HTML', () => {
  afterEach(async () => {
    const mounted = root;
    if (mounted) await act(async () => mounted.unmount());
    root = null;
    host?.remove();
    host = null;
    configStore.resetServerSync();
    resetStorageBackend();
    document.body.replaceChildren();
  });

  test('a Pi plan review saves html, then markdown, to the server config', async () => {
    setStorageBackend(memoryStorage());
    const synced: Array<Record<string, unknown>> = [];
    configStore.setServerSync((payload) => { synced.push(payload); });
    await mount('pi');

    const toggle = row()?.querySelector<HTMLElement>('button, [role="switch"], input');
    expect(toggle).toBeTruthy();

    await act(async () => toggle!.click());
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect((synced.at(-1)?.displayOptions as Record<string, unknown>)?.planFormat).toBe('html');

    await act(async () => toggle!.click());
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect((synced.at(-1)?.displayOptions as Record<string, unknown>)?.planFormat).toBe('markdown');
  });

  test('hidden outside Pi plan reviews', async () => {
    setStorageBackend(memoryStorage());
    await mount('claude-code');
    expect(row()).toBeNull();
  });
});
