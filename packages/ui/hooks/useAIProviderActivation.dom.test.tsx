import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AIProviderOption } from '../utils/aiProvider';

const hasDom = typeof document !== 'undefined';
const hookModule = hasDom ? await import('./useAIProviderActivation') : null;

const realFetch = globalThis.fetch;
let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  globalThis.fetch = realFetch;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(providers: AIProviderOption[] | undefined): (id: string, activation?: { picked?: boolean }) => void {
  const { useAIProviderActivation } = hookModule!;
  let activate: ((id: string, activation?: { picked?: boolean }) => void) | null = null;
  function Harness() {
    activate = useAIProviderActivation({ providers, onCapabilities: () => {} });
    return null;
  }
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Harness />));
  return (id, activation) => activate!(id, activation);
}

function recordFetches(): string[] {
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return Response.json({ available: true, providers: [], defaultProvider: null });
  }) as typeof fetch;
  return urls;
}

const bridgeOnly: AIProviderOption[] = [
  {
    id: 'session-bridge',
    name: 'session-bridge',
    models: [],
    sessionBridge: { host: 'claude-code', status: 'ready', modes: { turn: true, transient: false } },
  },
];

describe.if(hasDom)('useAIProviderActivation', () => {
  // At page load the selection can still hold the saved cookie's id for one
  // render. On a session-bridge server that id is not offered for Ask AI, and
  // activating it would start Codex discovery anyway.
  test('never activates a provider the server does not list', () => {
    const urls = recordFetches();
    const activate = mount(bridgeOnly);
    activate('codex-sdk');
    activate('session-bridge');
    expect(urls).toEqual(['/api/ai/capabilities?activate=session-bridge']);
  });

  // A session-bridge server lists the SDK providers beside the bridge (#4693)
  // but selects the bridge: the saved cookie's id, still selected for one
  // render, must not start that provider's discovery. Picking it does.
  test('beside a bridge, activates a listed provider only when the person picked it', () => {
    const urls = recordFetches();
    const activate = mount([...bridgeOnly, { id: 'codex-sdk', name: 'codex-sdk', models: [] }]);
    activate('codex-sdk');
    expect(urls).toEqual([]);
    activate('codex-sdk', { picked: true });
    expect(urls).toEqual(['/api/ai/capabilities?activate=codex-sdk']);
  });

  test('without a providers list it activates any id, as before', () => {
    const urls = recordFetches();
    const activate = mount(undefined);
    activate('codex-sdk');
    expect(urls).toEqual(['/api/ai/capabilities?activate=codex-sdk']);
  });
});
