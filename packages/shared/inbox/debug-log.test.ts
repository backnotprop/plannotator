import { describe, expect, test } from 'bun:test';
import { cleanWindowRecord, debugPageId, debugRoute, debugRouteLabel, isDebugRequestId, pullCloseFields, pullKeyForLog, resolveInboxDebug } from './debug-log';
import { inboxId } from '@plannotator/core/inbox-types';

const MSG = 'msg_01J9Z3V5K8Q2W4E6R7T8Y9M0NP';
const PAGE = 'p1793536686632-48213';
const REQUEST = `${PAGE}-7`;

describe('what may enter the debug log', () => {
  test('a route keeps its own words and real ids; a query, a file name and a typed word do not get in', () => {
    expect(debugRoute(`/api/inbox/messages/${MSG}/reply`)).toBe(`/api/inbox/messages/${MSG}/reply`);
    expect(debugRoute(`/api/inbox/threads/${MSG}/draft/delete`)).toBe(`/api/inbox/threads/${MSG}/draft/delete`);
    expect(debugRoute(`/api/inbox/messages/${MSG}/actions/a-0123abcd-2`)).toBe(`/api/inbox/messages/${MSG}/actions/a-0123abcd-2`);
    expect(debugRoute('/api/inbox/search?q=salary+review')).toBe('/api/inbox/search');
    expect(debugRoute('/api/inbox/ref?url=https%3A%2F%2Fexample.com%2Fprivate')).toBe('/api/inbox/ref');
    expect(debugRoute('/api/inbox/embeds/salary-review.pdf')).toBe('/api/inbox/embeds/*');
    expect(debugRoute('/api/inbox/agents/Secret%20Project')).toBe('/api/inbox/agents/*');
  });

  test("the board's close and reopen show as themselves, here and on another machine, not as `*/*`", () => {
    expect(debugRoute('/api/inbox/pulls/close')).toBe('/api/inbox/pulls/close');
    expect(debugRoute('/api/inbox/pulls/reopen')).toBe('/api/inbox/pulls/reopen');
    const machine = inboxId('ibx');
    expect(debugRoute(`/api/inbox/m/${machine}/pulls/close`)).toBe(`/api/inbox/m/${machine}/pulls/close`);
  });

  test("a close's debug line says what and how it ended, never which PR; the kept line's key is the key or `*`", () => {
    expect(pullCloseFields('close', 200, undefined, 'local', 'window')).toEqual({ act: 'close', ok: true, status: 200, via: 'local', by: 'window' });
    expect(pullCloseFields('reopen', 409, 'reopen_not_closed_here', 'tailnet', 'machine')).toEqual({ act: 'reopen', ok: false, status: 409, code: 'reopen_not_closed_here', via: 'tailnet', by: 'machine' });
    expect(pullCloseFields('close', 0, 'threw', 'local', 'window')).toMatchObject({ ok: false, status: 0, code: 'threw' });
    expect(pullCloseFields('close', 404, 'something typed', 'local', 'window')).toMatchObject({ code: 'other' });
    expect(Object.keys(pullCloseFields('close', 200, undefined, 'local', 'window'))).not.toContain('key');
    expect(pullKeyForLog('gitlab.example.com/group/sub/api!12')).toBe('gitlab.example.com/group/sub/api!12');
    expect(pullKeyForLog('Fix the salary review page')).toBe('*');
  });

  test('every id the Inbox really makes survives in a route', () => {
    for (const prefix of ['msg', 'prj', 'ses', 'dec', 'dev', 'upl', 'drf', 'crd', 'tdy', 'ibx'] as const) {
      const id = inboxId(prefix);
      expect(debugRoute(`/api/inbox/x/${id}`)).toBe(`/api/inbox/*/${id}`);
    }
  });

  test('words dressed as an id do not get in: a known prefix is not enough', () => {
    for (const segment of ['msg_zebraquartz-the-layoffs-start-monday', 'drf_zebraquartz-my-private-note', 'att_zebraquartz-secret-file-name', 'msg_01j9z3v5k8q2w4e6r7t8y9m0np', 'msg_01J9Z3V5K8Q2W4E6R7T8Y9M0NI']) {
      expect(debugRoute(`/api/inbox/outbox/${segment}/download`)).toBe('/api/inbox/outbox/*/download');
    }
  });

  test('a window record is rebuilt from allowed fields: anything else, and any free text, is gone', () => {
    const clean = cleanWindowRecord({
      t: 1000,
      ev: 'req_start',
      page: PAGE,
      seq: 3,
      id: REQUEST,
      method: 'POST',
      route: '/api/inbox/search?q=salary',
      words: 'the words of a reply',
      body: { text: 'a draft' },
      error: 'a message with words in it',
      thread: 'my private note',
      side: 'server',
    });
    expect(clean).toEqual({ t: 1000, side: 'window', ev: 'req_start', page: PAGE, seq: 3, id: REQUEST, method: 'POST', route: '/api/inbox/search' });
  });

  test("a minute's list reads keep our own cause names, joined ones too, and nothing else", () => {
    const lists = { record: 5, 'deliveries+linked': 2, Zebraquartz: 1, 'record+Zebraquartz': 1, pins: 'Zebraquartz' };
    expect(cleanWindowRecord({ t: 1, ev: 'list_reads', n: 7, lists, launched: 3 })).toEqual({ t: 1, side: 'window', ev: 'list_reads', n: 7, lists: { record: 5, 'deliveries+linked': 2 }, launched: 3 });
  });

  test('the fields a page fills in take only their exact shape', () => {
    const words = { id: 'pthe-layoffs-start-1', page: 'pmy-private-note', error: 'Zebraquartz', protocol: 'zebra/1.1', thread: 'msg_zebraquartz-the-layoffs-start-monday', method: 'ZEBRA' };
    expect(cleanWindowRecord({ t: 1, ev: 'req_fail', ...words })).toEqual({ t: 1, side: 'window', ev: 'req_fail' });
    expect(cleanWindowRecord({ t: 1, ev: 'req_fail', error: 'TypeError', protocol: 'h2', thread: MSG, id: REQUEST })).toEqual({ t: 1, side: 'window', ev: 'req_fail', error: 'TypeError', protocol: 'h2', thread: MSG, id: REQUEST });
    // A thread is a message id, and only that.
    expect(cleanWindowRecord({ t: 1, ev: 'send_press', thread: 'a-0123abcd-2' })).toEqual({ t: 1, side: 'window', ev: 'send_press' });
  });

  test("a crash breadcrumb keeps the dead page's id, the ids it had open and its memory in MB; words are dropped", () => {
    const FILE = 'att_01J9Z3V5K8Q2W4E6R7T8Y9M0NP';
    const gone = { t: 1, ev: 'renderer_gone', last_page: PAGE, ms: 4200, thread: MSG, file: FILE, view: 'full', heap: 912, imgs: 190, discarded: false };
    expect(cleanWindowRecord(gone)).toEqual({ ...gone, side: 'window' });
    expect(cleanWindowRecord({ t: 1, ev: 'mem', heap: 455.4, heap_limit: 4295, imgs: 190, nodes: 19499 })).toEqual({ t: 1, side: 'window', ev: 'mem', heap: 455, heap_limit: 4295, imgs: 190, nodes: 19499 });
    expect(cleanWindowRecord({ t: 1, ev: 'slow_ui', what: 'record-refresh', ms: 208, heap: 600 })).toEqual({ t: 1, side: 'window', ev: 'slow_ui', what: 'record-refresh', ms: 208, heap: 600 });
    const words = { last_page: 'pmy-private-note', file: 'design/salaries.md', view: 'the layoffs', heap: 'big', imgs: -1, nodes: 'many', discarded: 'yes' };
    expect(cleanWindowRecord({ t: 1, ev: 'renderer_gone', ...words })).toEqual({ t: 1, side: 'window', ev: 'renderer_gone' });
  });

  test('voice lines keep their fixed words and timings; dictated words, a transcript or a free value are dropped', () => {
    expect(cleanWindowRecord({ t: 1, ev: 'voice_press', input: 'press', phase: 'opening', mode: 'tap' })).toEqual({ t: 1, side: 'window', ev: 'voice_press', input: 'press', phase: 'opening', mode: 'tap' });
    expect(cleanWindowRecord({ t: 1, ev: 'voice_phase', phase: 'idle', prompting: false, slow: true, trouble: 'micfailed' })).toEqual({ t: 1, side: 'window', ev: 'voice_phase', phase: 'idle', prompting: false, slow: true, trouble: 'micfailed' });
    expect(cleanWindowRecord({ t: 1, ev: 'voice_open', step: 'stream', ok: false, ms: 812, audio: 'interrupted', error: 'NotReadableError' })).toEqual({ t: 1, side: 'window', ev: 'voice_open', step: 'stream', ok: false, ms: 812, audio: 'interrupted', error: 'NotReadableError' });
    const words = { input: 'the layoffs', phase: 'Rename the build step.', mode: 'hold to talk', trouble: 'the layoffs start', step: 'zebra', audio: 'zebra', ok: 'yes', prompting: 'no', text: 'Rename the build step.', said: 'Text added' };
    expect(cleanWindowRecord({ t: 1, ev: 'voice_phase', ...words })).toEqual({ t: 1, side: 'window', ev: 'voice_phase' });
  });

  test('a near miss keeps its distance, side and the mic size; a press keeps its signed offset; anything else is dropped', () => {
    expect(cleanWindowRecord({ t: 1, ev: 'voice_miss', px: 9, edge: 'below', phase: 'listening', mode: 'tap', w: 36, h: 36, other: true })).toEqual({ t: 1, side: 'window', ev: 'voice_miss', px: 9, edge: 'below', phase: 'listening', mode: 'tap', w: 36, h: 36, other: true });
    expect(cleanWindowRecord({ t: 1, ev: 'voice_press', input: 'release', phase: 'listening', dx: -14, dy: 3 })).toEqual({ t: 1, side: 'window', ev: 'voice_press', input: 'release', phase: 'listening', dx: -14, dy: 3 });
    expect(cleanWindowRecord({ t: 1, ev: 'voice_miss', px: -3, edge: 'the send button', w: 'wide', dx: 1e9, dy: 'up', other: 'Send', target: 'BUTTON' })).toEqual({ t: 1, side: 'window', ev: 'voice_miss' });
  });

  test('a page id and its request ids are digits, and pass their own check', () => {
    const page = debugPageId(1793536686632.4);
    expect(page).toMatch(/^p\d+-\d+$/);
    expect(isDebugRequestId(`${page}-12`)).toBe(true);
    expect(isDebugRequestId(page)).toBe(false);
    expect(isDebugRequestId('guest-put-these-words-in-the-file')).toBe(false);
  });

  test('what is not a window record is dropped', () => {
    expect(cleanWindowRecord({ t: 1, ev: 'anything else' })).toBeNull();
    expect(cleanWindowRecord({ ev: 'page_load' })).toBeNull();
    expect(cleanWindowRecord('page_load')).toBeNull();
  });

  test("a slow moment's reads name the kind of read, never the thread or a file; its long frames keep only identifier-shaped names", () => {
    expect(debugRouteLabel(`/api/inbox/threads/${MSG}?q=salary`)).toBe('threads/id');
    expect(debugRouteLabel('/api/inbox/embeds/salary-review.pdf')).toBe('embeds/*');
    const line = cleanWindowRecord({
      t: 1,
      ev: 'slow_ui',
      what: 'record-refresh',
      ms: 412.6,
      land: 300,
      render: 90,
      paint: 22,
      pg: 'drafts',
      vis: true,
      reads: [{ r: 'threads/id', ms: 280, b: 51234, par: 2, parse: 9 }, { r: `threads/${MSG}`, ms: 4 }, { r: 'salary review', ms: 1 }],
      fns: [{ f: 'renderThread', k: 'user-callback', ms: 120 }, { f: 'Secret Project', ms: 50 }, { f: 'x', k: 'BUTTON#salary.onclick' }],
      msgs: 'salary',
    });
    expect(line).toEqual({
      t: 1,
      side: 'window',
      ev: 'slow_ui',
      what: 'record-refresh',
      ms: 413,
      land: 300,
      render: 90,
      paint: 22,
      pg: 'drafts',
      vis: true,
      reads: [{ r: 'threads/id', ms: 280, b: 51234, par: 2, parse: 9 }],
      fns: [{ f: 'renderThread', k: 'user-callback', ms: 120 }, { f: 'x' }],
    });
    expect(cleanWindowRecord({ t: 1, ev: 'stall', ms: 250, block: 200, pg: 'Secret' })).toEqual({ t: 1, side: 'window', ev: 'stall', ms: 250, block: 200 });
  });

  test('on with the env value 1 or the config true, and nothing else', () => {
    expect(resolveInboxDebug({}, {})).toBe(false);
    expect(resolveInboxDebug({}, { PLANNOTATOR_INBOX_DEBUG: '1' })).toBe(true);
    expect(resolveInboxDebug({}, { PLANNOTATOR_INBOX_DEBUG: 'true' })).toBe(false);
    expect(resolveInboxDebug({ inboxDebug: true }, {})).toBe(true);
    expect(resolveInboxDebug({ inboxDebug: 'yes' }, {})).toBe(false);
  });
});
