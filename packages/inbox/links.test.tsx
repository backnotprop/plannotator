/**
 * Links in a message to the files it attached (links.ts): a link to one of
 * THAT message's attachments opens it beside the thread, a link to any other
 * local path is inert text that never reaches the server, and an external
 * link keeps opening in a new tab.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachment, InboxMessageWire } from '@plannotator/core/inbox-types';
import { attachmentDeepLink, attachmentDisplayPath, attachmentForLink, messageAttachmentForLink, normalizeLinkPath, projectFileOfLink } from './links';
import { threadLinkAttachments } from './artifacts';
import { setComponentTooltips, resetComponentTooltips } from '@plannotator/ui/components/HostTitle';
import { tooltipOf, unhover } from './testing/tooltip';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { MessageBody } = (hasDom ? await import('./components/Thread') : { MessageBody: null }) as typeof import('./components/Thread');
const Viewer = (hasDom ? (await import('@plannotator/ui/components/Viewer')).Viewer : null) as typeof import('@plannotator/ui/components/Viewer')['Viewer'];
const { parseMarkdownToBlocks } = await import('@plannotator/ui/utils/parser');

const ROOT = '/work/app';

function attachment(id: string, path: string, extra: Partial<InboxAttachment> = {}): InboxAttachment {
  return {
    id,
    path,
    named_path: null,
    name: path.slice(path.lastIndexOf('/') + 1),
    kind: path.endsWith('.html') ? 'html' : 'markdown',
    sent_sha256: 'a'.repeat(64),
    size: 10,
    sent_at: '2026-10-10T10:00:00.000Z',
    sent_mtime: '2026-10-10T10:00:00.000Z',
    ...extra,
  };
}

const MOCK = attachment('att_mock', `${ROOT}/design/mock.html`);
const PLAN = attachment('att_plan', `${ROOT}/docs/plan.md`, { named_path: `${ROOT}/docs/current-plan.md` });

test('a link matches an attachment by its path from the sender folder or the project root', () => {
  const options = { attachments: [MOCK, PLAN], root: ROOT, base: `${ROOT}/design` };
  expect(attachmentForLink('mock.html', options)?.id).toBe('att_mock');
  expect(attachmentForLink('./mock.html#top', options)?.id).toBe('att_mock');
  expect(attachmentForLink('design/mock.html?x=1', options)?.id).toBe('att_mock');
  expect(attachmentForLink('../docs/plan.md', options)?.id).toBe('att_plan');
  expect(attachmentForLink(`${ROOT}/design/mock.html`, options)?.id).toBe('att_mock');
  // The path the agent named, for a symlink.
  expect(attachmentForLink('docs/current-plan.md', options)?.id).toBe('att_plan');
  // A bare file name: the one attachment with that name.
  expect(attachmentForLink('plan.md', options)?.id).toBe('att_plan');
  // Not attached: another file, a name in another folder, a path out of the project.
  expect(attachmentForLink('notes.md', options)).toBeNull();
  expect(attachmentForLink('other/mock.html', options)).toBeNull();
  expect(attachmentForLink('../../../etc/passwd', options)).toBeNull();
});

test('a percent-encoded link and a Windows path still match', () => {
  const spaced = attachment('att_sp', `${ROOT}/my mock.html`);
  expect(attachmentForLink('my%20mock.html', { attachments: [spaced], root: ROOT })?.id).toBe('att_sp');
  const win = attachment('att_win', 'C:\\work\\app\\mock.html');
  expect(attachmentForLink('mock.html', { attachments: [win], root: 'C:\\work\\app' })?.id).toBe('att_win');
  expect(normalizeLinkPath('C:\\a\\b\\..\\c')).toBe('c:/a/c');
});

test("an attachment's display path is relative to the project, its deep link the window's own route", () => {
  expect(attachmentDisplayPath(MOCK, ROOT)).toBe('design/mock.html');
  expect(attachmentDisplayPath(PLAN, `${ROOT}/`)).toBe('docs/current-plan.md');
  expect(attachmentDisplayPath(attachment('att_out', '/elsewhere/x.md'), ROOT)).toBe('/elsewhere/x.md');
  const link = attachmentDeepLink('msg_1', 'att_2');
  expect(link).toBe('#thread=msg_1&file=att_2');
  // App.tsx reads the route from the hash with URLSearchParams.
  const params = new URLSearchParams(link.slice(1));
  expect([params.get('thread'), params.get('file')]).toEqual(['msg_1', 'att_2']);
});

test('two attachments with one name: a bare name picks neither', () => {
  const a = attachment('att_a', `${ROOT}/a/mock.html`);
  const b = attachment('att_b', `${ROOT}/b/mock.html`);
  expect(attachmentForLink('mock.html', { attachments: [a, b], root: ROOT })).toBeNull();
  expect(attachmentForLink('b/mock.html', { attachments: [a, b], root: ROOT })?.id).toBe('att_b');
});

// Issue #4108: agents re-send a plan as it changes, and a later message links it without attaching it again.
const PLAN_V1 = attachment('att_plan_1', `${ROOT}/docs/harbor-plan.md`);
const PLAN_V2 = attachment('att_plan_2', `${ROOT}/docs/harbor-plan.md`, { sent_at: '2026-10-10T11:00:00.000Z' });
const PLAN_THREAD = [
  { attachments: [PLAN_V1, MOCK] },
  { attachments: [] },
  { attachments: [PLAN_V2] },
  { attachments: [] },
] as unknown as InboxMessageWire[];

test("a link to a file another message of the thread attached opens its newest send; the message's own send first", () => {
  const thread = threadLinkAttachments(PLAN_THREAD);
  // Each file once, its newest send, and the same array on the next read.
  expect(thread.map((a) => a.id)).toEqual(['att_plan_2', 'att_mock']);
  expect(threadLinkAttachments(PLAN_THREAD)).toBe(thread);
  const resolve = (href: string, own: InboxAttachment[]) => messageAttachmentForLink(href, { attachments: own, thread, root: ROOT, base: null })?.id ?? null;
  // A message that only links it: the newest send, by path or by its bare name (two sends of one file are not two files).
  expect(resolve('harbor-plan.md', [])).toBe('att_plan_2');
  expect(resolve('docs/harbor-plan.md', [])).toBe('att_plan_2');
  expect(resolve('design/mock.html', [])).toBe('att_mock');
  // The message that attached it opens its own send, the one it speaks of.
  expect(resolve('harbor-plan.md', [PLAN_V1])).toBe('att_plan_1');
  // Attached nowhere in the thread: still nothing.
  expect(resolve('notes.md', [])).toBeNull();
  // Without the thread's files (another host), only the message's own.
  expect(messageAttachmentForLink('harbor-plan.md', { attachments: [], root: ROOT })).toBeNull();
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  resetComponentTooltips();
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function message(body: string, attachments: InboxAttachment[]): InboxMessageWire {
  return {
    id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    thread_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    project_id: 'prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
    author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Claude Code' },
    body,
    attachments,
    questions: [],
  } as unknown as InboxMessageWire;
}

async function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(node);
  });
}

test.skipIf(!hasDom)('in a message, an attached file opens beside the thread; an unattached one is inert; an external link is unchanged', async () => {
  // The Inbox draws ui's hover text as component tooltips (App.tsx configurePlannotatorUI).
  setComponentTooltips(true);
  const opened: string[] = [];
  const fetched: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    fetched.push(String(input));
    return Promise.resolve(new Response('{}'));
  }) as typeof fetch;
  try {
    const body = [
      ':::question',
      'Which layout should the settings page use?',
      '',
      'The two-column one keeps the preview visible. See [the mock](mock.html).',
      '',
      '- [ ] Two columns',
      '- [ ] One column',
      ':::',
      '',
      'Also [my notes](notes.md) and [the docs](https://example.com/docs).',
      '',
      '<p><a href="mock.html">raw mock</a> and <a href="secret.md">raw other</a></p>',
    ].join('\n');
    await mount(
      <MessageBody
        message={message(body, [MOCK])}
        projectRoot={ROOT}
        onOpenAttachment={(a) => opened.push(a.id)}
        readOnly={false}
        answers={new Map()}
        onPick={() => {}}
        footerFor={() => null}
      />,
    );

    // The link inside the question's context is a real, focusable link that opens the pane.
    const mock = [...host!.querySelectorAll<HTMLAnchorElement>('a[data-local-link="open"]')].find((a) => a.textContent?.includes('the mock'))!;
    expect(mock).toBeDefined();
    // Its href is the window's own deep link to the file, so a new tab opens it there.
    expect(mock.getAttribute('href')).toBe('#thread=msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ&file=att_mock');
    // The tooltip (a component, never a native title) names the file by its path in the project, not its bare name.
    expect(mock.hasAttribute('title')).toBe(false);
    expect(await tooltipOf(mock)).toBe('Open design/mock.html beside the thread');
    unhover(mock);
    // A screen reader still hears it, as the link's description.
    expect(document.getElementById(mock.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Open design/mock.html beside the thread');
    await act(async () => mock.click());
    expect(opened).toEqual(['att_mock']);

    // A raw-HTML link to the same attachment opens it too.
    const rawMock = [...host!.querySelectorAll<HTMLAnchorElement>('a[data-local-link="open"]')].find((a) => a.textContent === 'raw mock')!;
    expect(rawMock.getAttribute('href')).toBe('#thread=msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ&file=att_mock');
    await act(async () => rawMock.click());
    expect(opened).toEqual(['att_mock', 'att_mock']);

    // A Cmd/Ctrl click is the browser's (a new tab at the deep link), never the pane.
    for (const link of [mock, rawMock]) {
      const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
      await act(async () => {
        link.dispatchEvent(modified);
      });
      expect(modified.defaultPrevented).toBe(false);
    }
    expect(opened).toEqual(['att_mock', 'att_mock']);

    // Not attached: no href anywhere, so a click goes nowhere and nothing is fetched.
    const notes = host!.querySelector<HTMLElement>('[data-local-link="unavailable"]')!;
    expect(notes.textContent).toBe('my notes');
    expect(notes.tagName).toBe('SPAN');
    expect(notes.hasAttribute('title')).toBe(false);
    expect(await tooltipOf(notes)).toContain('Not attached');
    unhover(notes);
    expect(document.getElementById(notes.getAttribute('aria-describedby') ?? '')?.textContent).toContain('Not attached');
    const rawOther = [...host!.querySelectorAll<HTMLElement>('[data-local-link="unavailable"]')].find((el) => el.textContent === 'raw other')!;
    expect(rawOther.hasAttribute('href')).toBe(false);
    await act(async () => {
      notes.click();
      rawOther.click();
    });
    expect(opened).toEqual(['att_mock', 'att_mock']);
    expect(host!.querySelector('a[href="notes.md"], a[href="secret.md"]')).toBeNull();
    expect(fetched.filter((url) => url.includes('notes.md') || url.includes('secret.md'))).toEqual([]);

    // External: a new tab, no opener, as before.
    const external = host!.querySelector<HTMLAnchorElement>('a[href="https://example.com/docs"]')!;
    expect(external.getAttribute('target')).toBe('_blank');
    expect(external.getAttribute('rel')).toBe('noopener noreferrer');
    expect(external.hasAttribute('data-local-link')).toBe(false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test.skipIf(!hasDom)('in a message, a link to a plan an earlier message attached opens its newest send, not "Not attached"', async () => {
  const opened: string[] = [];
  await mount(
    <MessageBody
      message={message('The plan changed again: see [the plan](docs/harbor-plan.md).', [])}
      projectRoot={ROOT}
      threadAttachments={threadLinkAttachments(PLAN_THREAD)}
      onOpenAttachment={(a) => opened.push(a.id)}
      readOnly={false}
      answers={new Map()}
      onPick={() => {}}
      footerFor={() => null}
    />,
  );
  expect(host!.querySelector('[data-local-link="unavailable"]')).toBeNull();
  const plan = host!.querySelector<HTMLAnchorElement>('a[data-local-link="open"]')!;
  expect(plan.getAttribute('href')).toBe('#thread=msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ&file=att_plan_2');
  await act(async () => plan.click());
  expect(opened).toEqual(['att_plan_2']);
});

// A reply that attaches nothing gives the thread a new messages array. Every message's links resolve through the
// thread's files, so a new array of the same files rebuilt every raw-HTML block of the thread, taking out and putting
// back the players in it: the "untouched" video of inbox-inline-media.spec.ts was touched too (PR #4319 CI, WebKit).
test.skipIf(!hasDom)('a reply that attaches nothing leaves every raw-HTML block of the thread as drawn; a newly attached file rebuilds it', async () => {
  const raw = message('<p>The run: <a href="docs/harbor-plan.md">the plan</a> <span>kept</span></p>', []);
  const withThread = (thread: readonly InboxAttachment[]) => (
    <MessageBody
      message={raw}
      projectRoot={ROOT}
      threadAttachments={thread}
      onOpenAttachment={() => {}}
      readOnly={false}
      answers={new Map()}
      onPick={() => {}}
      footerFor={() => null}
    />
  );
  const thread = (messages: object[]) => threadLinkAttachments(messages.map((m) => ({ thread_id: 'thr_raw', ...m })) as unknown as InboxMessageWire[]);
  const first = [{ attachments: [PLAN_V1] }, { attachments: [] }];
  await mount(withThread(thread(first)));
  const drawn = host!.querySelector('[data-block-type="html"] span, .html-block span, p span');
  expect(drawn?.textContent).toBe('kept');
  await act(async () => root!.render(withThread(thread([...first, { attachments: [] }]))));
  expect(host!.contains(drawn)).toBe(true);
  // A file attached anew changes what the links open: the block is drawn again, with the new send.
  await act(async () => root!.render(withThread(thread([...first, { attachments: [PLAN_V2] }]))));
  expect(host!.contains(drawn)).toBe(false);
});

// The owner, 2026-11-11 ("why don't those URLs work"): `[the mock](mock.html?variant=2)` opens the page with that
// query, as a tab would. The query used to be dropped, so every such link opened the same default page.
test.skipIf(!hasDom)("a link to an attached HTML page hands over the link's query and fragment; a Markdown file's are not", async () => {
  const opened: Array<[string, string | undefined]> = [];
  const body = '[two](mock.html?variant=2) [two at top](design/mock.html?variant=2#top) [plain](mock.html) [plan](docs/current-plan.md?x=1)';
  await mount(
    <MessageBody
      message={message(body, [MOCK, PLAN])}
      projectRoot={ROOT}
      onOpenAttachment={(a, start) => opened.push([a.id, start])}
      readOnly={false}
      answers={new Map()}
      onPick={() => {}}
      footerFor={() => null}
    />,
  );
  for (const link of host!.querySelectorAll<HTMLAnchorElement>('a[data-local-link="open"]')) await act(async () => link.click());
  expect(opened).toEqual([
    ['att_mock', '?variant=2'],
    ['att_mock', '?variant=2#top'],
    ['att_mock', undefined],
    ['att_plan', undefined],
  ]);
});

test.skipIf(!hasDom)('with component tooltips off (other hosts), a resolved local link keeps its native title and gains no aria attributes', async () => {
  await mount(
    <MessageBody
      message={message('See [the mock](mock.html) and [my notes](notes.md).', [MOCK])}
      projectRoot={ROOT}
      onOpenAttachment={() => {}}
      readOnly={false}
      answers={new Map()}
      onPick={() => {}}
      footerFor={() => null}
    />,
  );
  const mock = host!.querySelector<HTMLAnchorElement>('a[data-local-link="open"]')!;
  expect(mock.getAttribute('title')).toBe('Open design/mock.html beside the thread');
  const notes = host!.querySelector<HTMLElement>('[data-local-link="unavailable"]')!;
  expect(notes.getAttribute('title')).toContain('Not attached');
  for (const node of [mock, notes]) {
    expect(node.hasAttribute('aria-describedby')).toBe(false);
    expect(node.hasAttribute('aria-label')).toBe(false);
  }
  expect(host!.querySelectorAll('[data-host-title-description]').length).toBe(0);
});

test.skipIf(!hasDom)('a Viewer without resolveLocalLink draws a local link as it always has', async () => {
  const body = 'See [the mock](mock.html) and [notes](notes.md).';
  await mount(
    <Viewer
      blocks={parseMarkdownToBlocks(body, { frontmatter: false })}
      markdown={body}
      annotations={[]}
      onAddAnnotation={() => {}}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="selection"
      taterMode={false}
      maxWidth={null}
      stickyActions={false}
      disableCodePathValidation
      readOnly
    />,
  );
  expect(host!.querySelector('[data-local-link]')).toBeNull();
  expect(host!.querySelector('a[href="mock.html"]')).not.toBeNull();
  expect(host!.querySelector('a[href="notes.md"]')).not.toBeNull();
});

test('the project file a link that names no attachment may mean: relative to the root, with its line; nothing outside the project', () => {
  expect(projectFileOfLink('src/a.ts')).toEqual({ path: 'src/a.ts' });
  expect(projectFileOfLink('src/a.ts#L12')).toEqual({ path: 'src/a.ts', line: 12 });
  expect(projectFileOfLink('src/a.ts:12')).toEqual({ path: 'src/a.ts', line: 12 });
  expect(projectFileOfLink('src/a.ts:12-20')).toEqual({ path: 'src/a.ts', line: 12, lineEnd: 20 });
  expect(projectFileOfLink('src/a.ts#L12-L20')).toEqual({ path: 'src/a.ts', line: 12, lineEnd: 20 });
  expect(projectFileOfLink('src/a.ts:12:4')).toEqual({ path: 'src/a.ts', line: 12 });
  expect(projectFileOfLink('src/a.ts:12:4')).toEqual({ path: 'src/a.ts', line: 12 });
  expect(projectFileOfLink('my%20file.ts')).toEqual({ path: 'my file.ts' });
  // The path stays as written: the server knows the folder the agent wrote from.
  expect(projectFileOfLink('/work/wt/src/a.ts')).toEqual({ path: '/work/wt/src/a.ts' });
  expect(projectFileOfLink('../a.ts')).toEqual({ path: '../a.ts' });
  expect(projectFileOfLink('#top')).toBeNull();
  expect(projectFileOfLink('src/')).toBeNull();
});
