import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AgentCapabilities } from '@plannotator/ui/types';

/**
 * Antigravity on the "Start a guided review?" landing page: selecting it
 * lazily fetches POST /api/agents/engine-choices?engine=antigravity, renders
 * its Model and Effort pickers (never falling through to Pi), and sends
 * { provider: 'guide', engine: 'antigravity', model, thinking } on Generate.
 */
const hasDom = typeof document !== 'undefined';
const EmptyModule = hasDom ? await import('./GuideEmptyState') : null;
const storage = hasDom ? await import('@plannotator/ui/utils/storage') : null;
const catalogModule = hasDom ? await import('@plannotator/ui/hooks/useModelCatalogs') : null;
const choicesModule = hasDom ? await import('@plannotator/ui/hooks/useEngineChoices') : null;

const REPORTED_CHOICES = {
  models: [
    { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
    { id: 'gemini-4-hydrogen-medium', label: 'Gemini Hydrogen (Medium)' },
  ],
  efforts: [
    { id: 'low', label: 'Low' },
    { id: 'high', label: 'High' },
  ],
};

const capabilities = {
  mode: 'review',
  available: true,
  providers: [
    { id: 'claude', name: 'Claude Code', available: true },
    { id: 'guide', name: 'Guided Review', available: true },
    { id: 'antigravity', name: 'Antigravity', available: true },
  ],
} as AgentCapabilities;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
let choiceRequests: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
  if (!hasDom) return;
  const memory = new Map<string, string>();
  storage!.setStorageBackend({
    getItem: (k) => memory.get(k) ?? null,
    setItem: (k, v) => void memory.set(k, v),
    removeItem: (k) => void memory.delete(k),
  });
  catalogModule!.__resetModelCatalogsForTests();
  choicesModule!.__resetEngineChoicesForTests();
  choiceRequests = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/agents/engine-choices')) {
      choiceRequests.push(`${init?.method ?? 'GET'} ${url}`);
      return Response.json(REPORTED_CHOICES);
    }
    if (url.startsWith('/api/ai/capabilities')) {
      return Response.json({
        providers: [{ id: 'claude-agent-sdk', modelsSource: 'discovered', models: [{ id: 'sonnet', label: 'Sonnet', default: true }] }],
      });
    }
    if (url === '/api/agents/guide-instructions') return Response.json({ instructions: '' });
    if (url === '/api/guides') return Response.json([]);
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = realFetch;
  storage?.resetStorageBackend();
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

async function pickInlineOption(labelPrefix: string, optionText: string) {
  const trigger = [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
    b.textContent?.includes(labelPrefix),
  );
  expect(trigger).toBeDefined();
  await act(async () => trigger!.click());
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="option"], button')].find(
    (el) => el.textContent?.trim() === optionText,
  );
  expect(option).toBeDefined();
  await act(async () => option!.click());
  await settle();
}

describe.if(hasDom)('GuideEmptyState with Antigravity', () => {
  test('selecting Antigravity lazily loads models and efforts and launches with the chosen pair', async () => {
    const launched: unknown[] = [];
    const GuideEmptyState = EmptyModule!.GuideEmptyState;
    root = createRoot(host!);
    await act(async () => {
      root!.render(
        <GuideEmptyState
          capabilities={capabilities}
          launchJob={async (p) => { launched.push(p); return null; }}
          onBack={() => {}}
        />,
      );
    });
    await settle();

    // Not picked yet: never starts agy.
    expect(choiceRequests).toEqual([]);

    await pickInlineOption('Engine', 'Antigravity');
    expect(choiceRequests).toEqual(['POST /api/agents/engine-choices?engine=antigravity']);

    await pickInlineOption('Model', 'Gemini Hydrogen (Medium)');
    await pickInlineOption('Effort', 'High');

    const generate = [...host!.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.trim() === 'Generate guide',
    );
    expect(generate).toBeDefined();
    await act(async () => generate!.click());
    await settle();

    expect(launched).toEqual([
      {
        provider: 'guide',
        label: 'Guided Review',
        engine: 'antigravity',
        model: 'gemini-4-hydrogen-medium',
        thinking: 'high',
      },
    ]);
  });
});
