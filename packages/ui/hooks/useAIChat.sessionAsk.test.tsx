/**
 * "Ask this session" in the shared chat hook: the busy choice and the
 * separate-AI fallback re-ask a question, and the plain wire is unchanged for
 * every other provider.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as useAIChatModule from './useAIChat';
import type { AITransport } from './useAIChat';
import type { AIContext } from '@plannotator/core';

const setAITransport = useAIChatModule.setAITransport;
const resetAITransport = useAIChatModule.resetAITransport;
const useAIChat = useAIChatModule.useAIChat;

const hasDom = typeof document !== 'undefined';

type HookResult = ReturnType<typeof useAIChat>;

const CONTEXT: AIContext = { mode: 'annotate', annotate: { content: '# Doc', filePath: '/repo/doc.md' } };

function sse(...messages: unknown[]): Response {
  const body = messages.map((m) => `data: ${JSON.stringify(m)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function Harness({ resultRef }: { resultRef: { current: HookResult | null } }) {
  resultRef.current = useAIChat({ context: CONTEXT, providerId: 'session-bridge' });
  return null;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  resetAITransport();
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount(): Promise<{ current: HookResult | null }> {
  host = document.createElement('div');
  document.body.appendChild(host);
  const resultRef: { current: HookResult | null } = { current: null };
  await act(async () => {
    root = createRoot(host!);
    root.render(<Harness resultRef={resultRef} />);
  });
  return resultRef;
}

describe.if(hasDom)('useAIChat — Ask this session', () => {
  test('a plain question sends exactly the old query body (no busy policy)', async () => {
    const queries: unknown[] = [];
    setAITransport({
      session: async () => Response.json({ sessionId: 's1' }),
      query: async (body) => {
        queries.push(body);
        return sse({ type: 'text_delta', delta: 'hi' });
      },
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();
    await act(async () => { await chat.current!.ask({ prompt: 'q' }); });
    expect(queries).toEqual([{ sessionId: 's1', prompt: 'q' }]);
  });

  test('agent_busy → "Ask when it finishes" re-asks in place with the wait policy', async () => {
    const queries: Array<Record<string, unknown>> = [];
    setAITransport({
      session: async () => Response.json({ sessionId: 's1' }),
      query: async (body) => {
        queries.push(body as Record<string, unknown>);
        if (queries.length === 1) {
          return sse({ type: 'error', code: 'agent_busy', error: 'The session is busy with another turn.' });
        }
        return sse({ type: 'status', status: 'waiting' }, { type: 'status', status: 'running' }, { type: 'text_delta', delta: 'answer' });
      },
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();

    await act(async () => { await chat.current!.ask({ prompt: 'why?' }); });
    const busy = chat.current!.messages[0];
    expect(busy.response.errorCode).toBe('agent_busy');

    await act(async () => { await chat.current!.retry(busy.question.id, { busyPolicy: 'wait' }); });
    expect(queries[1]).toEqual({ sessionId: 's1', prompt: 'why?', busyPolicy: 'wait' });
    expect(chat.current!.messages).toHaveLength(1);
    const answered = chat.current!.messages[0].response;
    expect(answered.text).toBe('answer');
    expect(answered.error).toBeUndefined();
    expect(answered.status).toBeUndefined();
  });

  // An "Explain this finding" ask: the chat shows the short line, the session
  // gets the full prompt, and the busy re-ask keeps both.
  test('a display prompt shows in the chat; the session gets the full prompt, also on the re-ask', async () => {
    const queries: Array<Record<string, unknown>> = [];
    setAITransport({
      session: async () => Response.json({ sessionId: 's1' }),
      query: async (body) => {
        queries.push(body as Record<string, unknown>);
        if (queries.length === 1) return sse({ type: 'error', code: 'agent_busy', error: 'busy' });
        return sse({ type: 'text_delta', delta: 'answer' });
      },
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();
    await act(async () => { await chat.current!.ask({ prompt: 'FULL PROMPT', displayPrompt: 'Short' }); });
    expect(chat.current!.messages[0].question.prompt).toBe('Short');
    expect(queries[0].prompt).toBe('FULL PROMPT');

    await act(async () => { await chat.current!.retry(chat.current!.messages[0].question.id, { busyPolicy: 'wait' }); });
    expect(queries[1].prompt).toBe('FULL PROMPT');
    expect(chat.current!.messages[0].question.prompt).toBe('Short');
  });

  // The failure this guards: session_taken_over handled like any error, which
  // hides the partial answer and raises the panel's error banner.
  test('session_taken_over keeps the streamed answer and records the note, not an error', async () => {
    setAITransport({
      session: async () => Response.json({ sessionId: 's1' }),
      query: async () =>
        sse(
          { type: 'text_delta', delta: 'Because ' },
          { type: 'error', code: 'session_taken_over', error: 'NOTE-SENTINEL' },
        ),
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();
    await act(async () => { await chat.current!.ask({ prompt: 'why?' }); });
    const { response } = chat.current!.messages[0];
    expect(response.text).toBe('Because ');
    expect(response.notice).toBe('NOTE-SENTINEL');
    expect(response.error).toBeUndefined();
    expect(response.isStreaming).toBe(false);
    expect(chat.current!.error).toBeNull();
  });

  test('notice events attach to response.notice without ending the stream', async () => {
    setAITransport({
      session: async () => Response.json({ sessionId: 's1' }),
      query: async () =>
        sse(
          { type: 'notice', notice: 'Antigravity ran a command without asking; its own settings allowed it.' },
          { type: 'text_delta', delta: 'Done.' },
          { type: 'result', sessionId: 's1', success: true },
        ),
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();
    await act(async () => { await chat.current!.ask({ prompt: 'why?' }); });
    const { response } = chat.current!.messages[0];
    expect(response.text).toBe('Done.');
    expect(response.notice).toBe('Antigravity ran a command without asking; its own settings allowed it.');
    expect(response.error).toBeUndefined();
    expect(response.isStreaming).toBe(false);
  });

  test('the fallback re-asks on a fresh session of the other provider', async () => {
    const sessions: Array<Record<string, unknown>> = [];
    const queries: Array<Record<string, unknown>> = [];
    setAITransport({
      session: async (body) => {
        sessions.push(body as Record<string, unknown>);
        return Response.json({ sessionId: `s${sessions.length}` });
      },
      query: async (body) => {
        queries.push(body as Record<string, unknown>);
        return queries.length === 1
          ? sse({ type: 'error', code: 'session_gone', error: 'gone' })
          : sse({ type: 'text_delta', delta: 'from pi-sdk' });
      },
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();

    await act(async () => { await chat.current!.ask({ prompt: 'q' }); });
    const questionId = chat.current!.messages[0].question.id;
    await act(async () => { await chat.current!.retry(questionId, { providerId: 'pi-sdk' }); });

    expect(sessions.map((s) => s.providerId)).toEqual(['session-bridge', 'pi-sdk']);
    expect(queries[1].sessionId).toBe('s2');
    expect(chat.current!.sessionId).toBe('s2');
    expect(chat.current!.messages.map((m) => m.response.text)).toEqual(['from pi-sdk']);
  });
});

describe.if(hasDom)('useAIChat — onDelivered', () => {
  test('called once when the question lands, never for a busy answer, and again on the retry that lands', async () => {
    let calls = 0;
    const queries: Array<Record<string, unknown>> = [];
    setAITransport({
      session: async () => Response.json({ sessionId: 's1' }),
      query: async (body) => {
        queries.push(body as Record<string, unknown>);
        if (queries.length === 1) return sse({ type: 'error', code: 'agent_busy', error: 'busy' });
        return sse({ type: 'text_delta', delta: 'a' }, { type: 'text_delta', delta: 'b' }, { type: 'result', result: 'ab' });
      },
      abort: async () => {},
      permission: () => {},
    } satisfies AITransport);
    const chat = await mount();
    await act(async () => { await chat.current!.ask({ prompt: 'q', onDelivered: () => { calls += 1; } }); });
    expect(calls).toBe(0);
    // The callback never reaches the wire.
    expect(Object.keys(queries[0]!)).not.toContain('onDelivered');
    const busyId = chat.current!.messages[0]!.question.id;
    await act(async () => { await chat.current!.retry(busyId, { busyPolicy: 'wait' }); });
    expect(calls).toBe(1);
  });
});
