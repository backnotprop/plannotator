/**
 * A bare `@name` in an Inbox message links by who wrote it (mentionLinks.ts): Grok Bot's to X for a valid X handle,
 * any other agent's (and the person's) to the project's GitHub or GitLab user page only for a name that forge allows,
 * and no link without a repository or for a name that cannot exist there. What regresses: a Grok Bot summary's
 * `@harbor_pete` linking to an impossible `github.com/harbor_pete`, or an agent's underscore name linking at all.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProjectRepo } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { MessageBody } = (hasDom ? await import('./components/Thread') : { MessageBody: null }) as typeof import('./components/Thread');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const GROK = { kind: 'agent', host: 'cloud-grok', session: 'ses_g', name: 'Nightly scout' } as const;
const CLAUDE = { kind: 'agent', host: 'claude-code', session: 'ses_1', name: 'Claude Code' } as const;
const GITHUB: InboxProjectRepo = { display: 'harbor-labs/harbor', host: 'github.com' };
const GITLAB: InboxProjectRepo = { display: 'quill/quill-docs', host: 'gitlab.com' };

async function render(body: string, author: InboxMessageWire['author'], repo: InboxProjectRepo | null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  const message = { id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ', thread_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ', project_id: 'prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ', author, body, attachments: [], questions: [] } as unknown as InboxMessageWire;
  await act(async () => {
    root = createRoot(host!);
    root.render(<MessageBody message={message} projectRoot="/work/harbor" repo={repo} onOpenAttachment={() => {}} readOnly answers={new Map()} onPick={() => {}} footerFor={() => null} />);
  });
}

/** The link drawn for `@name`, or null when it is not a link. */
const hrefOf = (name: string) => [...host!.querySelectorAll<HTMLAnchorElement>('a')].find((a) => a.textContent === `@${name}`)?.getAttribute('href') ?? null;
const drawn = (name: string) => host!.textContent!.includes(`@${name}`);

test.skipIf(!hasDom)("Grok Bot's valid X handle links to X, repo or not", async () => {
  for (const repo of [GITHUB, null]) {
    await render('Worth a look: @harbor_pete and @quill_jo posted about it.', GROK, repo);
    expect(hrefOf('harbor_pete')).toBe('https://x.com/harbor_pete');
    expect(hrefOf('quill_jo')).toBe('https://x.com/quill_jo');
    act(() => root?.unmount());
    host?.remove();
  }
});

test.skipIf(!hasDom)("Grok Bot's name that cannot be an X handle is not a link", async () => {
  await render('Ask @harbor-pete or @harborpetethesixth.', GROK, GITHUB);
  expect(drawn('harbor-pete')).toBe(true);
  expect(hrefOf('harbor-pete')).toBeNull();
  expect(hrefOf('harborpetethesixth')).toBeNull();
});

test.skipIf(!hasDom)("a coding agent's valid GitHub login links to the project's GitHub", async () => {
  await render('Thanks @charlie-dunn for the review.', CLAUDE, GITHUB);
  expect(hrefOf('charlie-dunn')).toBe('https://github.com/charlie-dunn');
});

test.skipIf(!hasDom)("a coding agent's underscore name is not a GitHub link (no such login can exist)", async () => {
  await render('Thanks @harbor_pete for the review.', CLAUDE, GITHUB);
  expect(drawn('harbor_pete')).toBe(true);
  expect(hrefOf('harbor_pete')).toBeNull();
});

test.skipIf(!hasDom)('on a GitLab project an underscore name is a valid username and links to its GitLab', async () => {
  await render('Thanks @bob_tully.', CLAUDE, GITLAB);
  expect(hrefOf('bob_tully')).toBe('https://gitlab.com/bob_tully');
});

test.skipIf(!hasDom)('a project with no repository links no @name', async () => {
  await render('Thanks @charlie-dunn.', CLAUDE, null);
  expect(drawn('charlie-dunn')).toBe(true);
  expect(hrefOf('charlie-dunn')).toBeNull();
});

test.skipIf(!hasDom)("the person's own message follows the forge rule too, and code and an e-mail stay untouched", async () => {
  await render('cc @charlie-dunn and @harbor_pete; mail bob@quill.dev; run `npm i @harbor/cli`.', { kind: 'person' }, GITHUB);
  expect(hrefOf('charlie-dunn')).toBe('https://github.com/charlie-dunn');
  expect(hrefOf('harbor_pete')).toBeNull();
  expect(host!.querySelector('a[href*="github.com/quill"]')).toBeNull();
  expect(host!.querySelector('code')?.textContent).toBe('npm i @harbor/cli');
});
