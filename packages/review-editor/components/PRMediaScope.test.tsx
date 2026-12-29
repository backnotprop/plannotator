/** DOM-gated (DOM_TESTS=1, tests/dom-test-list.txt). */
import { afterEach, describe, expect, mock, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { GithubPRMetadata, PRContext } from '@plannotator/shared/pr-types';
import { ReviewStateProvider, type ReviewState } from '../dock/ReviewStateContext';
import { buildPRArtifacts } from '../utils/prArtifacts';
import { artifactContentProxyUrl } from '../dock/panels/artifactDocument';
import { mediaArtifact } from '../utils/prMediaTarget';
import { expectFocusOn, expectFocusWithin } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';

const { ReviewPRArtifactsPanel } = (hasDom ? await import('../dock/panels/ReviewPRArtifactsPanel') : {}) as typeof import('../dock/panels/ReviewPRArtifactsPanel');
const { MarkdownBody } = (hasDom ? await import('./MarkdownBody') : {}) as typeof import('./MarkdownBody');
const { AnnotatableDescription } = (hasDom ? await import('./AnnotatableDescription') : {}) as typeof import('./AnnotatableDescription');

const SHOT = 'https://github.com/user-attachments/assets/1111-shot';
const CLIP = 'https://github.com/user-attachments/assets/2222-clip';
const ELSEWHERE = 'https://example.com/elsewhere.png';

const metadata: GithubPRMetadata = {
  platform: 'github',
  host: 'github.com',
  owner: 'acme',
  repo: 'widgets',
  number: 42,
  title: 'Improve widgets',
  author: 'octocat',
  baseBranch: 'main',
  headBranch: 'better-widgets',
  baseSha: 'base',
  headSha: 'head',
  url: 'https://github.com/acme/widgets/pull/42',
};

const COMMENT = [`![shot](${SHOT})`, CLIP, `![elsewhere](${ELSEWHERE})`].join('\n\n');

const context: PRContext = {
  body: '',
  state: 'OPEN',
  isDraft: false,
  labels: [],
  reviewDecision: '',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  comments: [{ id: 'c1', author: 'hubot', body: COMMENT, createdAt: '2026-11-01T00:00:00Z', url: '' }],
  reviews: [],
  reviewThreads: [],
  checks: [],
  linkedIssues: [],
};

const artifacts = buildPRArtifacts(metadata, context);
const idOf = (url: string) => artifacts.find((artifact) => artifact.url === url)!.id;

function state(overrides: Partial<ReviewState>): ReviewState {
  return {
    prMetadata: metadata,
    prContext: context,
    prArtifacts: artifacts,
    openPRArtifact: () => {},
    prArtifactFocus: null,
    onPRArtifactFocusHandled: () => {},
    isPRContextLoading: false,
    prContextError: null,
    fetchPRContext: () => {},
    descriptionAnnotations: [],
    selectedDescriptionAnnotationId: null,
    onAddDescriptionAnnotation: () => {},
    onSelectDescriptionAnnotation: () => {},
    onAskAIForDescription: () => {},
    commentAnnotations: [],
    selectedCommentAnnotationId: null,
    onAddCommentAnnotation: () => {},
    onSelectCommentAnnotation: () => {},
    onAskAIForComment: () => {},
    ...overrides,
  } as ReviewState;
}

describe.if(hasDom)('PR text pictures and videos open in Artifacts (DOM)', () => {
  let roots: Root[] = [];
  let hosts: HTMLElement[] = [];

  async function render(node: React.ReactElement): Promise<HTMLElement> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    hosts.push(host);
    await act(async () => root.render(node));
    return host;
  }

  afterEach(async () => {
    for (const root of roots) await act(async () => root.unmount());
    for (const host of hosts) host.remove();
    roots = [];
    hosts = [];
    localStorage.clear();
  });

  test('a picture or video link in a comment opens its artifact by click and keyboard; another picture opens in place', async () => {
    const openPRArtifact = mock((_id: string) => {});
    const host = await render(
      <ReviewStateProvider value={state({ openPRArtifact })}>
        <MarkdownBody prMedia markdown={COMMENT} />
      </ReviewStateProvider>,
    );

    const shot = host.querySelector<HTMLImageElement>('img[alt="shot"]')!;
    expect(shot.getAttribute('role')).toBe('button');
    expect(shot.tabIndex).toBe(0);
    await act(async () => shot.click());
    expect(openPRArtifact.mock.calls).toEqual([[idOf(SHOT)]]);

    await act(async () => {
      shot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(openPRArtifact.mock.calls.length).toBe(2);

    const clip = host.querySelector<HTMLAnchorElement>(`a[href="${CLIP}"]`)!;
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    await act(async () => clip.dispatchEvent(plain));
    expect(plain.defaultPrevented).toBe(true);
    expect(openPRArtifact.mock.calls.at(-1)).toEqual([idOf(CLIP)]);

    const newTab = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, metaKey: true });
    await act(async () => clip.dispatchEvent(newTab));
    expect(newTab.defaultPrevented).toBe(false);
    expect(openPRArtifact.mock.calls.length).toBe(3);

    const elsewhere = host.querySelector<HTMLImageElement>('img[alt="elsewhere"]')!;
    expect(elsewhere.getAttribute('role')).toBe('button');
    await act(async () => elsewhere.click());
    expect(openPRArtifact.mock.calls.length).toBe(3);
    expect(document.body.querySelectorAll(`img[src="${ELSEWHERE}"]`).length).toBe(2);
  });

  test('a picture shown through the proxy still finds its artifact; a look-alike does not', () => {
    const img = document.createElement('img');
    img.setAttribute('src', artifactContentProxyUrl(SHOT));
    expect(mediaArtifact(img, artifacts, metadata)?.id).toBe(idOf(SHOT));
    img.setAttribute('src', 'https://github.com.evil.example/user-attachments/assets/1111-shot');
    expect(mediaArtifact(img, artifacts, metadata)).toBeNull();
  });

  test('a screenshot written as an <img> tag in a description table opens its artifact', async () => {
    const table = ['| Before | After |', '| --- | --- |', `| <img width="560" alt="Before" src="${SHOT}"> | text |`].join('\n');
    const withTable = { ...context, body: table };
    const tableArtifacts = buildPRArtifacts(metadata, withTable);
    const openPRArtifact = mock((_id: string) => {});
    const host = await render(
      <ReviewStateProvider value={state({ prContext: withTable, prArtifacts: tableArtifacts, openPRArtifact })}>
        <AnnotatableDescription markdown={table} />
      </ReviewStateProvider>,
    );
    const shot = host.querySelector<HTMLImageElement>('tbody img')!;
    expect(shot.getAttribute('data-image-src')).toBe(SHOT);
    // happy-dom cannot load the proxy's address.
    await act(async () => {
      shot.removeAttribute('hidden');
      shot.removeAttribute('data-image-failed');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => shot.click());
    expect(openPRArtifact.mock.calls).toEqual([[tableArtifacts.find((a) => a.url === SHOT)!.id]]);
  });

  const panel = (overrides: Partial<ReviewState>) => (
    <ReviewStateProvider value={state(overrides)}>
      <ReviewPRArtifactsPanel {...({} as React.ComponentProps<typeof ReviewPRArtifactsPanel>)} />
    </ReviewStateProvider>
  );
  const viewer = () => document.querySelector<HTMLElement>('[data-image-lightbox]');

  test('the panel opens at the clicked item and un-hides it; a picture puts focus on its row', async () => {
    localStorage.setItem(`plannotator-pr-artifacts:hidden:${metadata.url}`, JSON.stringify([idOf(SHOT)]));
    const onPRArtifactFocusHandled = mock((_seq: number) => {});
    const host = await render(panel({ prArtifactFocus: { id: idOf(SHOT), seq: 7 }, onPRArtifactFocusHandled }));
    const row = host.querySelector<HTMLElement>(`[data-artifact-row="${idOf(SHOT)}"]`)!;
    expect(row.getAttribute('aria-current')).toBe('true');
    expectFocusOn(row, 'the clicked item\'s row');
    expect(onPRArtifactFocusHandled.mock.calls).toEqual([[7]]);
  });

  // Regresses: Tab walks the page behind the viewer.
  test('a video opens in the viewer, which keeps focus until it closes; then its row has it', async () => {
    const focus = { id: idOf(CLIP), seq: 1 };
    const host = await render(panel({ prArtifactFocus: focus }));
    const row = host.querySelector<HTMLElement>(`[data-artifact-row="${idOf(CLIP)}"]`)!;
    expect(row.getAttribute('aria-current')).toBe('true');
    expectFocusWithin(viewer(), 'the viewer');
    await act(async () => roots[0]!.render(panel({ prArtifactFocus: null })));
    await act(async () => void viewer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(viewer()).toBeNull();
    expectFocusOn(row, 'the video\'s row');
  });

  // Regresses: redo opens the viewer by itself.
  test('a comment on a video opens the viewer when it is picked, not when redo selects it', async () => {
    const commentAnnotations = [{
      id: 'n1', commentId: 'c1', commentAuthor: 'hubot', commentBody: '', text: 'Here.', createdAt: 1,
      artifact: { artifactId: idOf(CLIP), artifactName: 'clip', artifactUrl: CLIP, artifactKind: 'video' as const, sourceUrl: '', anchor: { kind: 'video' as const, timestamp: 3 } },
    }];
    const selected = { commentAnnotations, selectedCommentAnnotationId: 'n1' };
    const host = await render(panel(selected));
    expect(host.querySelector(`[data-artifact-row="${idOf(CLIP)}"]`)!.getAttribute('aria-current')).toBe('true');
    expect(viewer() === null).toBe(true);
    await act(async () => roots[0]!.render(panel({ ...selected, prArtifactFocus: { id: idOf(CLIP), seq: 1, comment: true } })));
    expect(viewer() === null).toBe(false);
  });
});
