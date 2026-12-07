/**
 * Code review's Ask AI with "Ask this session" connected: the choice between
 * the session and a separate provider (#4693), through the real AITab, its
 * config bar and the shared selection hook, wired the way App.tsx wires them.
 * DOM_TESTS=1.
 *
 * What regresses if this fails: a bridge-only server's bar stops looking as it
 * always has (the session's label, nothing to open); a server that lists
 * providers beside the session offers no way to pick one, or picks one by
 * default; picking a provider leaves the session's label, model or effort
 * pickers wrong; the pick is saved as the default provider (so a review
 * without a session would start on it); it is lost on a capabilities refresh
 * or a reload of the same review, or survives into the next review; the
 * answers of a mixed chat cannot be told apart; a pick while the session is
 * answering (or of what is already picked) resets the chat and so cancels the
 * agent's running turn; the saved provider paints before the session on load;
 * a pick restored after a reload never loads its model list.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act, useCallback } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AIChatEntry } from '../hooks/useAIChat';
import type { AIProviderOption } from '@plannotator/ui/utils/aiProvider';
import { setStorageBackend, resetStorageBackend, type StorageBackend } from '@plannotator/ui/utils/storage';

const hasDom = typeof document !== 'undefined';
const tabModule = hasDom ? await import('./AITab') : null;
const configModule = hasDom ? await import('@plannotator/ui/hooks/useAIProviderConfig') : null;
const providerModule = hasDom ? await import('@plannotator/ui/utils/aiProvider') : null;
const activationModule = hasDom ? await import('@plannotator/ui/hooks/useAIProviderActivation') : null;

const BRIDGE: AIProviderOption = {
  id: 'session-bridge',
  name: 'session-bridge',
  label: 'Ask this session · Claude Code',
  models: [],
  sessionBridge: { host: 'claude-code', status: 'ready', modes: { turn: true, transient: false } },
};
const CODEX: AIProviderOption = {
  id: 'codex-sdk',
  name: 'codex-sdk',
  models: [
    { id: 'gpt-a', label: 'GPT A', default: true, reasoningEfforts: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }] },
    { id: 'gpt-b', label: 'GPT B' },
  ],
};
const CLAUDE: AIProviderOption = { id: 'claude-agent-sdk', name: 'claude-agent-sdk', models: [{ id: 'sonnet', label: 'Sonnet', default: true }] };

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  memory.clear();
  setStorageBackend(memoryBackend);
  window.sessionStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetStorageBackend();
  window.sessionStorage.clear();
});

/** AITab as App.tsx wires it: a provider pick holds for this review only while a bridge is offered. */
function Review({ providers, pickKey, messages = [], isStreaming = false, isCreatingSession = false, onConfigChange, onRender }: {
  providers: AIProviderOption[];
  pickKey: string | null;
  messages?: AIChatEntry[];
  isStreaming?: boolean;
  isCreatingSession?: boolean;
  /** Every change the bar asks for (App.tsx resets the AI session on each). */
  onConfigChange?: (config: { providerId?: string | null }) => void;
  /** The selection each render hands the panel. */
  onRender?: (providerId: string | null) => void;
}) {
  const { AITab } = tabModule!;
  const { aiConfig, applyConfigChange } = configModule!.useAIProviderConfig({
    providers,
    defaultProvider: providers[0]?.id ?? null,
    available: providers.length > 0,
    origin: 'claude-code',
    pagePickKey: pickKey,
  });
  onRender?.(aiConfig.providerId);
  const hasBridge = providers.some(providerModule!.isSessionBridgeProvider);
  const onChange = useCallback((config: { providerId?: string | null; model?: string | null; reasoningEffort?: string | null }) => {
    onConfigChange?.(config);
    applyConfigChange(config, hasBridge && config.providerId ? { persist: false } : undefined);
  }, [applyConfigChange, hasBridge, onConfigChange]);
  return (
    <AITab
      messages={messages}
      isCreatingSession={isCreatingSession}
      isStreaming={isStreaming}
      onScrollToLines={() => {}}
      onAskGeneral={() => {}}
      aiProviders={providers}
      aiConfig={aiConfig}
      onAIConfigChange={onChange}
    />
  );
}

function render(element: React.ReactElement): void {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => root!.render(element));
}

function bar(): HTMLElement {
  const el = host!.querySelector<HTMLElement>('[data-ai-config-bar]');
  if (!el) throw new Error('no config bar');
  return el;
}

/** The picker triggers in the bar, by their shown text. */
function triggers(): string[] {
  return [...bar().querySelectorAll<HTMLButtonElement>('[data-option-picker] > button')].map((b) => b.textContent ?? '');
}

function openProviderPicker(): HTMLElement[] {
  const trigger = bar().querySelector<HTMLButtonElement>('[data-option-picker] > button');
  if (!trigger) throw new Error('no provider picker');
  act(() => trigger.click());
  return [...bar().querySelectorAll<HTMLButtonElement>('[data-option-picker] button[aria-pressed]')];
}

function choose(label: string): void {
  const option = openProviderPicker().find((b) => b.textContent === label);
  if (!option) throw new Error(`no option ${label}`);
  act(() => option.click());
}

function savedDefaultProvider(): { providerId: string | null; byOrigin: unknown } {
  const settings = providerModule!.getAIProviderSettings();
  return { providerId: settings.providerId, byOrigin: settings.providerByOrigin };
}

describe.if(hasDom)('code review Ask AI: the session or a separate provider', () => {
  test('a server offering only the session shows its label as before, with nothing to open', () => {
    render(<Review providers={[BRIDGE]} pickKey="k1" />);
    expect(bar().textContent).toBe('Ask this session · Claude Code');
    expect(bar().querySelector('button')).toBeNull();
  });

  test('with providers beside the session, the session is the default and the same picker offers them', () => {
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" />);
    // Untouched: only the session's label, now a picker; no model or effort.
    expect(triggers()).toEqual(['Ask this session · Claude Code']);
    const options = openProviderPicker().map((b) => b.textContent);
    expect(options).toEqual(['Ask this session · Claude Code', 'Claude', 'Codex']);
  });

  test('picking a provider shows its model and effort, holds for this review, and is never saved as the default', () => {
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" />);
    choose('Codex');
    expect(triggers()).toEqual(['Codex', 'GPT A', 'Auto']);
    expect(savedDefaultProvider()).toEqual({ providerId: null, byOrigin: {} });

    // A model pick is remembered for that provider, as any model pick is, but
    // the provider still does not become the saved default.
    const modelTrigger = [...bar().querySelectorAll<HTMLButtonElement>('[data-option-picker] > button')][1]!;
    act(() => modelTrigger.click());
    const gptB = [...bar().querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find((b) => b.textContent === 'GPT B')!;
    act(() => gptB.click());
    expect(triggers()).toEqual(['Codex', 'GPT B']);
    expect(savedDefaultProvider()).toEqual({ providerId: null, byOrigin: {} });
    expect(providerModule!.getAIProviderSettings().preferredModels['codex-sdk']).toBe('gpt-b');

    // A capabilities refresh (e.g. the provider's activation) keeps the pick.
    render(<Review providers={[BRIDGE, { ...CLAUDE }, { ...CODEX }]} pickKey="k1" />);
    expect(triggers()[0]).toBe('Codex');
  });

  test('switching back to the session returns the bar to the session label alone', () => {
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" />);
    choose('Claude');
    expect(triggers()[0]).toBe('Claude');
    choose('Ask this session · Claude Code');
    expect(triggers()).toEqual(['Ask this session · Claude Code']);
    expect(savedDefaultProvider()).toEqual({ providerId: null, byOrigin: {} });
  });

  test('a reload of the same review keeps the pick; the next review starts on the session', () => {
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="review-1:provider" />);
    choose('Codex');
    act(() => root!.unmount());
    root = null;
    host!.remove();
    host = null;

    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="review-1:provider" />);
    expect(triggers()[0]).toBe('Codex');
    act(() => root!.unmount());
    root = null;
    host!.remove();
    host = null;

    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="review-2:provider" />);
    expect(triggers()).toEqual(['Ask this session · Claude Code']);
  });

  test('picking what is already picked changes nothing, so a running answer is never reset', () => {
    const changes: Array<{ providerId?: string | null }> = [];
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" onConfigChange={(c) => changes.push(c)} />);
    choose('Ask this session · Claude Code');
    expect(changes).toEqual([]);
    choose('Codex');
    choose('Codex');
    expect(changes).toEqual([{ providerId: 'codex-sdk' }]);
  });

  test('while a question is in flight the provider picker is disabled and opens nothing', () => {
    const streaming: AIChatEntry = {
      question: { id: 'q1', prompt: 'why?', createdAt: 1 },
      response: { questionId: 'q1', text: 'because', isStreaming: true, createdAt: 1, providerId: 'session-bridge' },
    };
    const busyChoice: AIChatEntry = {
      question: { id: 'q2', prompt: 'and?', createdAt: 1 },
      response: { questionId: 'q2', text: '', isStreaming: false, createdAt: 1, providerId: 'session-bridge', error: 'busy', errorCode: providerModule!.SESSION_ASK_ERROR_CODES.agentBusy },
    };
    const changes: Array<{ providerId?: string | null }> = [];
    const onConfigChange = (c: { providerId?: string | null }) => void changes.push(c);
    const providerTrigger = () => bar().querySelector<HTMLButtonElement>('[data-option-picker] > button')!;
    const states: Array<Partial<React.ComponentProps<typeof Review>>> = [
      { messages: [streaming], isStreaming: true },
      { messages: [streaming], isCreatingSession: true },
      { messages: [busyChoice] },
    ];
    for (const state of states) {
      render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" onConfigChange={onConfigChange} {...state} />);
      expect(providerTrigger().disabled).toBe(true);
      act(() => providerTrigger().click());
      expect(bar().querySelectorAll('button[aria-pressed]')).toHaveLength(0);
      expect(providerTrigger().getAttribute('aria-expanded')).toBe('false');
    }
    expect(changes).toEqual([]);

    // Answered: the picker works again.
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" onConfigChange={onConfigChange} messages={[{ ...streaming, response: { ...streaming.response, isStreaming: false } }]} />);
    expect(providerTrigger().disabled).toBe(false);
    choose('Claude');
    expect(changes).toEqual([{ providerId: 'claude-agent-sdk' }]);
  });

  test('the untouched picker carries no tooltip', () => {
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" />);
    expect(bar().querySelector('[title]')).toBeNull();
  });

  test('on load the bar shows the session from its first paint, whatever provider was saved', () => {
    providerModule!.saveAIProviderSelection({ providerId: 'claude-agent-sdk', model: 'sonnet', origin: null });
    const seen: Array<string | null> = [];
    // Before capabilities: no providers yet.
    render(<Review providers={[]} pickKey="k1" onRender={(id) => seen.push(id)} />);
    seen.length = 0;
    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" onRender={(id) => seen.push(id)} />);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['session-bridge']));
    expect(triggers()).toEqual(['Ask this session · Claude Code']);
  });

  test('after a reload, the provider picked for this review loads its model list', () => {
    const realFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return Response.json({ available: true, providers: [BRIDGE, CLAUDE, CODEX], defaultProvider: 'session-bridge' });
    }) as typeof fetch;
    try {
      // App.tsx's wiring: opening the Ask AI panel activates the selection,
      // as picked when it is the person's pick for this review.
      function Panel({ pickKey }: { pickKey: string }) {
        const providers = [BRIDGE, CLAUDE, CODEX];
        const { aiConfig, providerPicked } = configModule!.useAIProviderConfig({
          providers, defaultProvider: 'session-bridge', available: true, origin: 'claude-code', pagePickKey: pickKey,
        });
        const activate = activationModule!.useAIProviderActivation({ providers, onCapabilities: () => {} });
        React.useEffect(() => {
          activate(aiConfig.providerId, providerPicked ? { picked: true } : undefined);
        }, [aiConfig.providerId, providerPicked, activate]);
        return null;
      }
      window.sessionStorage.setItem('review-1:provider', 'codex-sdk');
      render(<Panel pickKey="review-1:provider" />);
      expect(urls).toContain('/api/ai/capabilities?activate=codex-sdk');

      // Without a pick for this review: the session, and no provider started.
      urls.length = 0;
      act(() => root!.unmount());
      root = null;
      host!.remove();
      host = null;
      render(<Panel pickKey="review-2:provider" />);
      expect(urls.filter((u) => u.includes('codex-sdk') || u.includes('claude-agent-sdk'))).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('a mixed chat says who answered each question; an unmixed one does not', () => {
    const entry = (id: string, providerId: string, model?: string): AIChatEntry => ({
      question: { id, prompt: `question ${id}`, createdAt: 1 },
      response: { questionId: id, text: `answer ${id}`, isStreaming: false, createdAt: 1, providerId, ...(model && { model }) },
    });
    const answeredBy = () => [...host!.querySelectorAll('[data-ai-answered-by]')].map((el) => el.textContent);

    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" messages={[entry('q1', 'session-bridge'), entry('q2', 'session-bridge')]} />);
    expect(answeredBy()).toEqual([]);

    render(<Review providers={[BRIDGE, CLAUDE, CODEX]} pickKey="k1" messages={[entry('q1', 'session-bridge'), entry('q2', 'codex-sdk', 'gpt-b')]} />);
    expect(answeredBy()).toEqual(['Ask this session · Claude Code', 'Codex · GPT B']);
  });
});
