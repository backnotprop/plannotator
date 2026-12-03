/**
 * A routine's model or effort cleared in "Runs as" (or dropped by picking another agent) is saved as cleared. The
 * request body used to carry the cleared field as `undefined`, which JSON drops, so the server kept the old model and a
 * reload brought it back; the same `undefined` was dropped from the edits the tab keeps through a reload. The cleared
 * field now goes as "", which the server reads as "none" (`optionalToken`), as the Mac app and the CLI's `--model ''`
 * send it. What regresses: a cleared model or effort that never reaches the server, or comes back after a reload.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { scheduledRow } from './testRows';

const hasDom = typeof document !== 'undefined';
const { useAutosave } = (hasDom ? await import('./useAutosave') : {}) as typeof import('./useAutosave');
const { resetScheduledForTests } = (hasDom ? await import('./store') : {}) as typeof import('./store');

type Autosave = ReturnType<typeof import('./useAutosave').useAutosave>;
type Call = { path: string; body: Record<string, unknown> };

const realFetch = globalThis.fetch;
let root: Root | null = null;
beforeEach(() => sessionStorage.clear());
afterEach(() => {
  globalThis.fetch = realFetch;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  sessionStorage.clear();
});

/** An off routine (its picks save at once) that runs with a model and an effort. */
const chosen = () => scheduledRow('sch_choice', { state: 'off', enabled: false, model: 'big-model', effort: 'high' });

/** The update route as the server keeps it: "" (or null) clears a model or effort. `answer: false`: no answer ever comes. */
function inbox(start: InboxScheduledRow, options: { answer: boolean } = { answer: true }) {
  let row = start;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    delete body.serverSession;
    calls.push({ path: String(input), body });
    if (!options.answer) return new Promise<Response>(() => {});
    const next: InboxScheduledRow = { ...row, ...(body as Partial<InboxScheduledRow>), updated_at: new Date(Date.now() + calls.length).toISOString() };
    for (const key of ['model', 'effort'] as const) if (key in body && (body[key] === '' || body[key] === null)) delete next[key];
    row = next;
    return new Response(JSON.stringify({ scheduled: row }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { calls, row: () => row };
}

function Harness({ record, into }: { record: InboxScheduledRow; into: { current: Autosave | null } }) {
  into.current = useAutosave({ id: record.id, record, fresh: () => { throw new Error('not new'); }, held: () => false, holdTyping: false, onCreated: () => {} });
  return null;
}

function mount(record: InboxScheduledRow) {
  resetScheduledForTests([record], true);
  const into: { current: Autosave | null } = { current: null };
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Harness record={record} into={into} />));
  return into;
}

async function settle() {
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));
}

const writes = (calls: Call[]) => calls.filter((c) => c.path === '/api/inbox/scheduled/sch_choice');

test.skipIf(!hasDom)('a model and effort cleared in Runs as are sent as cleared, the server drops them, and nothing is sent again', async () => {
  const server = inbox(chosen());
  const autosave = mount(chosen());
  await settle();
  await act(async () => autosave.current!.pick({ agent: 'claude-code', model: undefined, effort: undefined }));
  await settle();
  expect(writes(server.calls).map((c) => c.body)).toEqual([{ model: '', effort: '' }]);
  expect([server.row().model, server.row().effort]).toEqual([undefined, undefined]);
  expect(autosave.current!.status.kind).toBe('saved');
});

test.skipIf(!hasDom)("another agent picked (its model and effort go with it) clears the old agent's model and effort too", async () => {
  const server = inbox(chosen());
  const autosave = mount(chosen());
  await settle();
  // RunsAs hands an agent change on as `{ agent }` alone.
  await act(async () => autosave.current!.pick({ agent: 'codex', model: undefined, effort: undefined }));
  await settle();
  expect(writes(server.calls).map((c) => c.body)).toEqual([{ agent: 'codex', model: '', effort: '' }]);
  expect([server.row().agent, server.row().model, server.row().effort]).toEqual(['codex', undefined, undefined]);
});

test.skipIf(!hasDom)('a cleared model kept through a reload stays cleared, and is saved as cleared', async () => {
  // The write gets no answer and the page reloads: the server still has the model.
  const lost = inbox(chosen(), { answer: false });
  const before = mount(chosen());
  await settle();
  await act(async () => before.current!.pick({ agent: 'claude-code', model: undefined }));
  await settle();
  expect(writes(lost.calls).at(-1)?.body).toEqual({ model: '' });
  act(() => root?.unmount());
  root = null;

  const server = inbox(chosen());
  const after = mount(chosen());
  await settle();
  expect(after.current!.draft.model || null).toBeNull();
  expect(after.current!.draft.effort).toBe('high');
  expect(writes(server.calls).map((c) => c.body)).toEqual([{ model: '' }]);
  expect([server.row().model, server.row().effort]).toEqual([undefined, 'high']);
});
