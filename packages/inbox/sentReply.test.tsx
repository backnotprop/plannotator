/**
 * The person's own sent reply reads in their own words (the onboarding
 * audit, finding 7; owner approval 2026-10-24), drawn by the whole window
 * over a REAL Inbox in a temp data dir (its own process,
 * tests/helpers/inbox-dom-server.ts `sent-reply`). Before this the thread
 * showed what the agent gets: "Answered 1 question." and "## Answers to your
 * questions … ### Q1. … (line 4)" in large headings. Now:
 * - their words, then a short list "Q1 <prompt> → <answer>" read from the
 *   questions (`sent_reply_id`), a skip marked, grouped by the message that
 *   asked when the reply answered several;
 * - their comments' feedback after it, as before;
 * - a row takes them to its card (a folded message opens);
 * - the stored body, which agents get, is unchanged.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const hasDom = typeof document !== 'undefined';
const { InboxApp } = (hasDom ? await import('./App') : {}) as typeof import('./App');

const SERVER_SCRIPT = resolve(import.meta.dir, '../../tests/helpers/inbox-dom-server.ts');

type World = { project: string; sentReply: { thread: string; a: string; b: string; reply: string; simple: string; simpleReply: string; pictured: string; picturedReply: string } };

let child: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let worlds: World[] = [];
let ids: World['sentReply'];
let dir: string | null = null;
let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let savedEventSource: unknown;

function loopback(path: string, method = 'GET', body?: string): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => done({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', fail);
    if (body) req.write(body);
    req.end();
  });
}

const TESTS = 4;

beforeAll(async () => {
  if (!hasDom) return;
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-sent-reply-dom-')));
  mkdirSync(join(dir, 'bin'));
  writeFileSync(join(dir, 'bin', 'tailscale'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(dir, 'bin', 'tailscale'), 0o755);
  child = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), String(TESTS), 'sent-reply'], {
    env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PATH: `${join(dir, 'bin')}:${process.env.PATH}` },
    stdout: 'pipe',
    stderr: 'inherit',
  });
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  let line = '';
  while (!line.includes('\n')) {
    const { value, done } = await reader.read();
    if (done) throw new Error('the Inbox did not start');
    line += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const started = JSON.parse(line.trim()) as { port: number; worlds: World[] };
  port = started.port;
  worlds = started.worlds;
});

afterAll(async () => {
  if (!hasDom) return;
  child?.kill();
  await child?.exited;
  child = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

beforeEach(() => {
  if (!hasDom) return;
  ids = worlds.shift()!.sentReply;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = await loopback(String(input), init?.method ?? 'GET', init?.body ? String(init.body) : undefined);
    return new Response(answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  savedEventSource = (globalThis as Record<string, unknown>).EventSource;
  (globalThis as Record<string, unknown>).EventSource = class {
    addEventListener() {}
    close() {}
  };
  window.location.hash = '';
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  (globalThis as Record<string, unknown>).EventSource = savedEventSource;
});

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function openThread(thread: string, reply: string) {
  window.location.hash = `#thread=${thread}`;
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<InboxApp />);
  });
  const body = () => host!.querySelector<HTMLElement>(`.ib-body[data-message-id="${reply}"]`);
  await until(() => !!body(), 'the sent reply');
  return { el: host, body: body()! };
}

const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
// The answers' rows of the quiet list (parts/SentFeedback): what it was on, then the answer; a skip drawn quieter.
const rows = (body: HTMLElement) =>
  [...body.querySelectorAll<HTMLElement>('[data-sent-group^="q:"] [data-sent-row]')].map((row) => ({
    anchor: text(row.querySelector('.ib-sf-anchor')),
    answer: text(row.querySelector('.ib-sf-words')),
    skipped: row.querySelector('.ib-sf-muted') !== null,
  }));

test.skipIf(!hasDom)('a reply with words, answers on two messages, a skip and a comment: their words, the answers by message, the comment', async () => {
  const { body } = await openThread(ids.thread, ids.reply);
  expect(body.hasAttribute('data-sent-reply')).toBe(true);
  const shown = text(body);
  expect(shown.startsWith('Go with the dense table. Thanks!')).toBe(true);
  // None of what the store writes for the agent.
  expect(shown).not.toContain('Answered');
  expect(shown).not.toContain('Answers to your questions');
  expect(shown).not.toContain('(line');
  expect(shown).not.toContain('Your message msg_');
  expect(shown).not.toContain("Don't re-ask");
  expect(body.querySelector('h2, h3')?.textContent ?? '').not.toContain('Answers');

  const list = body.querySelector<HTMLElement>('[data-sent-feedback]')!;
  // Two asking messages: a group under each, in thread order.
  expect([...list.querySelectorAll('[data-sent-group]')].map((g) => g.getAttribute('data-sent-group'))).toEqual([`q:${ids.a}/`, `q:${ids.b}/`]);
  expect(text(list.querySelector('.ib-sf-title'))).toMatch(/^Answers to Claude Code's message, \d/);
  expect(text(list.querySelector('.ib-sf-count'))).toBe('2 answers');
  expect(rows(body)).toEqual([
    { anchor: 'Q1 Which layout should the export use?', answer: 'A dense table', skipped: false },
    { anchor: 'Q2 Should the export include voided invoices?', answer: 'Skipped', skipped: true },
    { anchor: 'Q1 Ship it behind a flag?', answer: 'Yes, behind a flag', skipped: false },
  ]);
  // The list sits between the words and the comment's feedback, which has no records here: drawn as text, whole.
  expect(shown.indexOf('Go with the dense table')).toBeLessThan(shown.indexOf('Answers to'));
  expect(shown.indexOf('Answers to')).toBeLessThan(shown.indexOf('Say which plan.'));
  expect(shown).toContain('Feedback on the attached files');
  expect(body.querySelector('[data-reply-feedback]')).not.toBeNull();
  expect(text(body.querySelector('[data-sent-as-sent]'))).toBe('What Claude Code got');
  // Hover text is component tooltips, never native titles.
  expect(list.querySelector('[title]')).toBeNull();

  // What the agent got is unchanged.
  const thread = JSON.parse((await loopback(`/api/inbox/threads/${ids.thread}`)).text).thread as { messages: { id: string; body: string }[] };
  const stored = thread.messages.find((m) => m.id === ids.reply)!.body;
  expect(stored.startsWith('Answered 2 questions, skipped 1.\n\nGo with the dense table. Thanks!')).toBe(true);
  expect(stored).toContain('## Answers to your questions');
  expect(stored).toContain(`### Your message ${ids.a}`);
}, 20_000);

test.skipIf(!hasDom)('a row shows its question: the folded message that asked opens, and its card is the target', async () => {
  const { el, body } = await openThread(ids.thread, ids.reply);
  const article = () => el.querySelector<HTMLElement>(`[data-message-article="${ids.a}"]`)!;
  expect(article().hasAttribute('data-folded')).toBe(true);
  const row = body.querySelector<HTMLButtonElement>(`button[data-sent-row^="${ids.a}/"]`)!;
  expect(text(row)).toBe('Q1 Which layout should the export use? A dense table');
  await act(async () => row.click());
  await until(() => !article().hasAttribute('data-folded'), 'the asking message opening');
  await until(() => el.querySelector(`[data-message-id="${ids.a}"] fieldset[data-question-key]`) !== null, 'its card');
}, 20_000);

test.skipIf(!hasDom)('an answer with pasted pictures draws like any answer: the short list, the pictures once as the attachments, no path', async () => {
  const { el, body } = await openThread(ids.pictured, ids.picturedReply);
  expect(text(body).startsWith('Answers to ')).toBe(true);
  expect(text(body)).not.toContain('Answers to your questions');
  expect(text(body)).not.toContain('Attached images');
  expect(text(body)).not.toContain('/uploads/');
  expect(body.querySelector('img')).toBeNull();
  expect(rows(body).map((r) => r.anchor)).toEqual(['Q1 Which search index should the docs use?']);
  expect(rows(body)[0]!.answer).toContain('Pagefind');
  expect(text(body.querySelector('[data-sent-as-sent]'))).toBe('What Claude Code got');
  const article = el.querySelector<HTMLElement>(`[data-message-article="${ids.picturedReply}"]`)!;
  await until(() => article.querySelector('.ib-attachments') !== null, 'the attachments');
  expect(article.querySelectorAll('.ib-attachments')).toHaveLength(1);
  expect(text(article.querySelector('.ib-attach-h'))).toBe('2 attachments');
  // The agent still gets each picture's path under its answer.
  const thread = JSON.parse((await loopback(`/api/inbox/threads/${ids.pictured}`)).text).thread as { messages: { id: string; body: string }[] };
  expect(thread.messages.find((m) => m.id === ids.picturedReply)!.body).toMatch(/\*\*Attached images:\*\*\n- \[shot-a\] `[^`]+shot-a\.png`\n- \[shot-b\] `/);
}, 20_000);

test.skipIf(!hasDom)('answers alone: no words, one message, one group', async () => {
  const { body } = await openThread(ids.simple, ids.simpleReply);
  expect(text(body).startsWith('Answers to ')).toBe(true);
  expect(body.querySelectorAll('[data-sent-group]').length).toBe(1);
  expect(rows(body)).toEqual([{ anchor: 'Q1 Which search index should the docs use?', answer: 'Pagefind', skipped: false }]);
  expect(text(body)).not.toContain('Answered');
}, 20_000);
