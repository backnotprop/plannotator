import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AgentCapabilities, AgentJobInfo } from '../types';

/**
 * Antigravity in the Agents tab: offered for reviews and guides when the
 * server lists it, with the models and efforts its own ACP session reported
 * (the capabilities shape packages/server/agent-jobs-antigravity.test.ts
 * checks the server produces), and its runs read like the others'.
 */
const hasDom = typeof document !== 'undefined';
const tabModule = hasDom ? await import('./AgentsTab') : null;
const storage = hasDom ? await import('../utils/storage') : null;
const catalogModule = hasDom ? await import('../hooks/useModelCatalogs') : null;
const choicesModule = hasDom ? await import('../hooks/useEngineChoices') : null;

/** The engine-choices requests the tab made, and how the next one answers (a pending promise holds it open). */
let choiceRequests: string[] = [];
let answerChoices: () => Promise<Response> = async () => Response.json(REPORTED_LISTS());
const REPORTED_LISTS = () => ({
  models: [{ id: 'gemini-flash-test', label: 'Flash (test)' }, { id: 'gemini-pro-test', label: 'Pro (test)' }],
  efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }],
});

const withAgy = (agy: Partial<AgentCapabilities['providers'][number]>) =>
  ({
    mode: 'review',
    available: true,
    providers: [
      { id: 'claude', name: 'Claude Code', available: true },
      { id: 'codex', name: 'Codex CLI', available: true },
      { id: 'guide', name: 'Guided Review', available: true },
      { id: 'antigravity', name: 'Antigravity', available: true, ...agy },
    ],
  }) as AgentCapabilities;

const REPORTED = {
  models: [{ id: 'gemini-flash-test', label: 'Flash (test)' }, { id: 'gemini-pro-test', label: 'Pro (test)' }],
  efforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }],
};

let root: Root | null = null;
let host: HTMLDivElement;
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
  answerChoices = async () => Response.json(REPORTED_LISTS());
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/agents/engine-choices')) {
      choiceRequests.push(`${init?.method ?? 'GET'} ${url}`);
      return answerChoices();
    }
    if (url.startsWith('/api/ai/capabilities')) {
      return Response.json({ providers: [{ id: 'claude-agent-sdk', modelsSource: 'discovered', models: [{ id: 'sonnet', label: 'Sonnet 5.5 (latest)', default: true }] }] });
    }
    if (url === '/api/agents/review-profiles') return Response.json({ profiles: [{ id: 'builtin:default', label: 'Default' }, { id: 'skill:security', label: 'Security' }] });
    if (url === '/api/agents/guide-instructions') return Response.json({ instructions: '' });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  globalThis.fetch = realFetch;
  storage?.resetStorageBackend();
});

async function render(props: Partial<React.ComponentProps<NonNullable<typeof tabModule>['AgentsTab']>>) {
  const AgentsTab = tabModule!.AgentsTab;
  root ??= createRoot(host);
  await act(async () =>
    root!.render(
      <AgentsTab jobs={[]} capabilities={null} onLaunch={() => null} onKillJob={() => {}} onKillAll={() => {}} externalAnnotations={[]} scope="All changes since main" {...props} />,
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

const q = (sel: string) => host.querySelector(sel) as HTMLElement | null;
const engineNames = (kind: 'review' | 'guide') =>
  [...host.querySelectorAll<HTMLElement>(`[data-launch-details="${kind}"] [role="radiogroup"][aria-label="Engine"] [role="radio"]`)].map((b) => b.getAttribute('aria-label'));

async function openDetails(kind: 'review' | 'guide') {
  await act(async () => q(`[data-launch-row="${kind}"] [aria-expanded]`)!.click());
}

describe.if(hasDom)('Antigravity in the Agents tab', () => {
  test('offered for both reviews and guides with its mark', async () => {
    await render({ capabilities: withAgy(REPORTED) });
    await openDetails('review');
    await openDetails('guide');
    expect(engineNames('review')).toEqual(['Claude', 'Codex', 'Antigravity']);
    expect(engineNames('guide')).toEqual(['Claude', 'Codex', 'Antigravity']);
    expect(q('[data-launch-details="review"] [role="radio"][aria-label="Antigravity"] img')).not.toBeNull();
    expect(q('[data-launch-details="guide"] [role="radio"][aria-label="Antigravity"] img')).not.toBeNull();
  });

  test('not installed: not offered at all', async () => {
    await render({ capabilities: withAgy({ available: false }) });
    await openDetails('review');
    expect(engineNames('review')).toEqual(['Claude', 'Codex']);
    expect(q('[aria-label="Antigravity"]')).toBeNull();
  });

  test('its reported efforts after Default, and Start sends the one picked', async () => {
    const launched: unknown[] = [];
    await render({ capabilities: withAgy(REPORTED), onLaunch: (p) => { launched.push(p); return null; } });
    await openDetails('review');
    await act(async () => q('[data-launch-details="review"] [role="radio"][aria-label="Antigravity"]')!.click());
    const efforts = [...host.querySelectorAll<HTMLElement>('[data-launch-details="review"] [role="radiogroup"][aria-label="Effort"] [role="radio"]')].map((b) => b.textContent);
    expect(efforts).toEqual(['Default', 'Low', 'High']);
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Effort"] [role="radio"]')].find((b) => b.textContent === 'High')!.click());
    await act(async () => q('[data-launch-start="review"]')!.click());
    expect(launched).toEqual([{ provider: 'antigravity', label: 'Code Review', thinking: 'high' }]);
  });

  test('no efforts reported: no effort choice, and Start sends no effort', async () => {
    const launched: unknown[] = [];
    // Its session offers no selects: the server's answer for the pick is two empty lists.
    answerChoices = async () => Response.json({ models: [], efforts: [] });
    await render({ capabilities: withAgy({ models: [] }), onLaunch: (p) => { launched.push(p); return null; } });
    await openDetails('review');
    await act(async () => q('[data-launch-details="review"] [role="radio"][aria-label="Antigravity"]')!.click());
    expect(q('[data-launch-details="review"] [role="radiogroup"][aria-label="Effort"]')).toBeNull();
    await act(async () => q('[data-launch-start="review"]')!.click());
    expect(launched).toEqual([{ provider: 'antigravity', label: 'Code Review' }]);
  });

  // The server lists Antigravity from PATH alone (no models): its lists are read
  // by starting agy, so only when a person picks it here, never on load.
  const pickAgy = () => act(async () => q('[data-launch-details="review"] [role="radio"][aria-label="Antigravity"]')!.click());
  const pickClaude = () => act(async () => q('[data-launch-details="review"] [role="radio"][aria-label="Claude"]')!.click());
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const modelOptions = async () => {
    const row = [...host.querySelectorAll<HTMLElement>('[data-launch-details="review"] span')].find((s) => s.textContent === 'Model')!.parentElement!;
    const field = row.querySelector<HTMLElement>('button[aria-expanded]')!;
    await act(async () => field.click());
    const names = [...row.querySelectorAll<HTMLElement>('button[aria-pressed]')].map((b) => b.textContent);
    await act(async () => field.click());
    return names;
  };

  test('not picked: its lists are never asked for', async () => {
    await render({ capabilities: withAgy({}) });
    await openDetails('review');
    await openDetails('guide');
    await settle();
    expect(engineNames('review')).toEqual(['Claude', 'Codex', 'Antigravity']);
    expect(choiceRequests).toEqual([]);
  });

  test('picked: one request; Default until the lists arrive, then its models and efforts', async () => {
    let release!: () => void;
    answerChoices = () => new Promise<Response>((resolve) => { release = () => resolve(Response.json(REPORTED_LISTS())); });
    await render({ capabilities: withAgy({}) });
    await openDetails('review');
    await pickAgy();
    expect(choiceRequests).toEqual(['POST /api/agents/engine-choices?engine=antigravity']);
    expect(await modelOptions()).toEqual(['Default']);
    expect(q('[data-launch-details="review"] [role="radiogroup"][aria-label="Effort"]')).toBeNull();
    await act(async () => release());
    await settle();
    expect(await modelOptions()).toEqual(['Default', 'Flash (test)', 'Pro (test)']);
    const efforts = [...host.querySelectorAll<HTMLElement>('[data-launch-details="review"] [role="radiogroup"][aria-label="Effort"] [role="radio"]')].map((b) => b.textContent);
    expect(efforts).toEqual(['Default', 'Low', 'High']);
    await pickClaude();
    await pickAgy();
    expect(choiceRequests.length).toBe(1);
  });

  test('a failed read leaves Default and is asked again on the next pick', async () => {
    answerChoices = async () => Response.json({ error: 'Antigravity did not list its models' }, { status: 502 });
    await render({ capabilities: withAgy({}) });
    await openDetails('review');
    await pickAgy();
    await settle();
    expect(await modelOptions()).toEqual(['Default']);
    answerChoices = async () => Response.json(REPORTED_LISTS());
    await pickClaude();
    await pickAgy();
    await settle();
    expect(choiceRequests.length).toBe(2);
    expect(await modelOptions()).toEqual(['Default', 'Flash (test)', 'Pro (test)']);
  });

  test('its run reads Antigravity, the model by its picker name, the effort, and runs again the same', async () => {
    const launched: unknown[] = [];
    const job = {
      id: 'agy-1', source: 'agent-agy1', provider: 'antigravity', engine: undefined, label: 'Code Review', status: 'done',
      startedAt: 1_000, endedAt: 61_000, command: ['agy', 'acp'], model: 'gemini-pro-test', thinking: 'high',
    } as unknown as AgentJobInfo;
    await render({ capabilities: withAgy(REPORTED), jobs: [job], onLaunch: (p) => { launched.push(p); return null; } });
    expect(q('[data-agent-job-row="done"] [data-agent-job-engine]')!.textContent).toBe('Antigravity · Pro (test) · high');
    await act(async () => q('[data-agent-job-row="done"] [aria-label="Run again"]')!.click());
    expect(launched).toEqual([{ provider: 'antigravity', label: 'Code Review', model: 'gemini-pro-test', thinking: 'high' }]);
  });

  test('picking Antigravity for a guide fetches choices lazily, keeps settings separate from review, and launches a guide job', async () => {
    const launched: unknown[] = [];
    await render({ capabilities: withAgy({}), onLaunch: (p) => { launched.push(p); return null; } });
    await openDetails('guide');
    await act(async () => q('[data-launch-details="guide"] [role="radio"][aria-label="Antigravity"]')!.click());
    await settle();
    expect(choiceRequests).toEqual(['POST /api/agents/engine-choices?engine=antigravity']);
    await act(async () => [...host.querySelectorAll<HTMLElement>('[data-launch-details="guide"] [role="radiogroup"][aria-label="Effort"] [role="radio"]')].find((b) => b.textContent === 'Low')!.click());
    await act(async () => q('[data-launch-start="guide"]')!.click());
    expect(launched).toEqual([{ provider: 'guide', label: 'Guided Review', engine: 'antigravity', thinking: 'low' }]);
    await openDetails('review');
    await act(async () => q('[data-launch-details="review"] [role="radio"][aria-label="Antigravity"]')!.click());
    await act(async () => q('[data-launch-start="review"]')!.click());
    expect(launched[1]).toEqual({ provider: 'antigravity', label: 'Code Review' });
  });
});
