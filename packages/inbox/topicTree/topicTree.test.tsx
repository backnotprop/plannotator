/**
 * DOM interaction tests for Inbox Topic Tree:
 * - Three views (List, Tree, Growth) + Fold/Expand + outside message link
 * - No custom attachments workspace: artifact references name their source and
 *   hand the file over to the thread's native Artifacts surface
 * - Duplicate provenance (#2 vs #6) across Growth fruits and Timeline rows
 * - Mixed-input Escape on Growth tooltips (persists across pointerleave/focusout, clears on active re-entry)
 * - Composite toolbar focusgroup / roving-tabindex fallback
 * - Topic Timeline modal 6-kind filtering, source jump and full canonical Markdown export
 * - Same-message link key stability on removal/reorder (no cross-assignment)
 * - Themes and same-topic refresh
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), listed in tests/dom-test-list.txt.
 */

import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { TopicTreeView } = (hasDom ? await import('./TopicTreeView') : {}) as typeof import('./TopicTreeView');
const { ThreadTopicTreeSlot } = (hasDom ? await import('./ThreadTopicTreeSlot') : {}) as typeof import('./ThreadTopicTreeSlot');
const { InboxFileSourceProvider, INBOX_FILE_SOURCE } = (hasDom ? await import('../fileSource') : {}) as typeof import('../fileSource');
const { createSyntheticTrailSignageModel } = (hasDom ? await import('./syntheticFixture') : {}) as typeof import('./syntheticFixture');
import type { InboxAttachmentState, InboxThread } from '@plannotator/core/inbox-types';
const { topicTreeRouteProps } = (hasDom ? await import('../app/writeRoute') : {}) as typeof import('../app/writeRoute');

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  if (hasDom) {
    document.body.innerHTML = '';
    document.documentElement.classList.remove('dark', 'light');
  }
});

function mountTopicTree(
  opts: {
    onExport?: (md: string, file: string) => void;
    onOpenInThread?: (id: string) => void;
    onOpenArtifacts?: () => void;
  } = {},
) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  const model = createSyntheticTrailSignageModel();
  act(() => {
    root!.render(
      <TopicTreeView
        model={model}
        onExportTimelineMarkdown={opts.onExport}
        onOpenMessageInThread={opts.onOpenInThread}
        onOpenNativeArtifacts={opts.onOpenArtifacts}
      />,
    );
  });
  return { host, model };
}

const run = hasDom ? describe : describe.skip;

run('TopicTreeView DOM interactions', () => {
  test('switches List / Tree / Growth views, collapses branches, and opens outside-tree message', () => {
    const opened: string[] = [];
    const { host } = mountTopicTree({ onOpenInThread: (id) => opened.push(id) });

    // List view initial state: 7 branches, branch-0 open, outside message link present.
    expect(host.querySelector('[data-topic-panel="list"]')).not.toBeNull();
    expect(host.querySelectorAll('#branches > li')).toHaveLength(7);
    const foldBtn = host.querySelector<HTMLButtonElement>('#fold')!;
    expect(foldBtn.textContent).toBe('Collapse all');
    act(() => foldBtn.click());
    expect(foldBtn.textContent).toBe('Expand all');
    expect(host.querySelectorAll('#branches details[open]')).toHaveLength(0);

    // Clicking unassigned outside-tree message previews it and allows jumping into thread.
    const outsideLink = host.querySelector<HTMLAnchorElement>('#outside-planning')!;
    act(() => outsideLink.click());
    expect(host.querySelector('#preview-title')?.textContent).toBe('Weekly sign check-in');
    const openThreadBtn = host.querySelector<HTMLButtonElement>('[data-open-in-thread="planning"]')!;
    act(() => openThreadBtn.click());
    expect(opened).toEqual(['planning']);

    // Tree view shows reply nodes, Picked in draft, and single-line Replaced badge.
    act(() => host.querySelector<HTMLButtonElement>('#view-tree')!.click());
    expect(host.querySelector('[data-topic-panel="tree"]')).not.toBeNull();
    expect(host.querySelector('#graph-old-label')?.textContent).toContain('Replaced');
    expect(host.querySelector('#graph-q-mount')?.textContent).toContain('Picked in draft');

    // Growth view renders 7 numbered fruits and expandable pruned branch.
    act(() => host.querySelector<HTMLButtonElement>('#view-growth')!.click());
    expect(host.querySelector('[data-topic-panel="growth"]')).not.toBeNull();
    expect(host.querySelectorAll('.ib-tt-canopy-fruit')).toHaveLength(7);
    expect(host.querySelector('#pruned-arrow-spec')).not.toBeNull();

    // The custom attachments workspace is gone: three view tabs only, and no
    // artifact card/preview/filter surfaces anywhere in the tree.
    expect([...host.querySelectorAll('#view-choice button')].map((b) => b.textContent)).toEqual(['List', 'Tree', 'Growth']);
    expect(host.querySelector('#view-artifacts')).toBeNull();
    expect(host.querySelector('.ib-tt-artifact-card')).toBeNull();
    expect(host.querySelector('#image-preview-dialog')).toBeNull();
  });

  test('Growth fruits locate the source message and hand artifact references to the native Artifacts surface', () => {
    let openedArtifacts = 0;
    const { host } = mountTopicTree({ onOpenArtifacts: () => (openedArtifacts += 1) });

    // Topbar Artifacts control opens the native thread surface, not a tree view.
    act(() => host.querySelector<HTMLButtonElement>('#artifacts-control')!.click());
    expect(openedArtifacts).toBe(1);
    expect(host.querySelector('[data-topic-tree-view]')).not.toBeNull();

    // Clicking a fruit stays in Growth, selects the message that brought it, and highlights only that fruit.
    act(() => host.querySelector<HTMLButtonElement>('#view-growth')!.click());
    const fruitSix = host.querySelector<HTMLButtonElement>('#fruit-6')!;
    act(() => fruitSix.click());
    expect(host.querySelector('[data-topic-panel="growth"]')).not.toBeNull();
    expect(host.querySelector('#preview-title')?.textContent).toBe('Compare the two map layouts');
    expect(host.querySelector('#fruit-6')?.hasAttribute('data-current')).toBe(true);
    expect(host.querySelector('#fruit-2')?.hasAttribute('data-current')).toBe(false);
    expect(fruitSix.getAttribute('aria-label')).toContain('Print proof test strip notes');

    // The message preview's artifact reference also opens the native Artifacts surface.
    act(() => host.querySelector<HTMLButtonElement>('#preview-references button[data-reference="map-layout-2"]')!.click());
    expect(openedArtifacts).toBe(2);
  });

  test('every source link is a real thread/message address that still selects in place on an ordinary click', () => {
    const host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
    const model = createSyntheticTrailSignageModel();
    act(() => root!.render(<TopicTreeView model={model} />));

    const hrefsOf = () => [...host.querySelectorAll<HTMLAnchorElement>('a[data-topic-msg]')].map((a) => a.getAttribute('href') ?? '');
    const expectRealAddress = () => {
      const hrefs = hrefsOf();
      expect(hrefs.length).toBeGreaterThan(0);
      for (const href of hrefs) {
        const params = new URLSearchParams(href.slice(1));
        expect(params.get('thread')).toBe(model.seed);
        expect(params.get('msg')).toBeTruthy();
        expect(params.has('topic-tree')).toBe(false);
      }
    };

    // List, Tree, Growth and the context rail all carry copyable addresses.
    expectRealAddress();
    act(() => host.querySelector<HTMLButtonElement>('#view-tree')!.click());
    expectRealAddress();
    act(() => host.querySelector<HTMLButtonElement>('#view-growth')!.click());
    expectRealAddress();

    // Timeline rows too (artifact rows and message rows).
    act(() => host.querySelector<HTMLButtonElement>('#timeline-control')!.click());
    expectRealAddress();
    const artifactRow = host.querySelector<HTMLAnchorElement>('#timeline-list li[data-reference] a[data-topic-msg]')!;
    expect(new URLSearchParams(artifactRow.getAttribute('href')!.slice(1)).get('msg')).toBeTruthy();
    act(() => host.querySelector<HTMLButtonElement>('#topic-timeline [data-dismiss]')!.click());

    // An ordinary click still selects in place (the address is only the fallback for copy or a new tab).
    act(() => host.querySelector<HTMLButtonElement>('#view-list')!.click());
    act(() => host.querySelector<HTMLAnchorElement>('#entry-q-legend')!.click());
    expect(host.querySelector('#preview-title')?.textContent).toBe('Where should the trail legend go?');
    expect(location.hash).not.toContain('topic-tree');
  });

  test('a Timeline artifact row highlights precisely its own Growth fruit, and Open in Artifacts stays native', () => {
    let openedArtifacts = 0;
    const { host } = mountTopicTree({ onOpenArtifacts: () => (openedArtifacts += 1) });

    act(() => host.querySelector<HTMLButtonElement>('#view-growth')!.click());
    act(() => host.querySelector<HTMLButtonElement>('#timeline-control')!.click());
    // #6 is the second reference to print-notes, on the map-layout message; #2 is the first.
    const row = host.querySelector<HTMLElement>('#timeline-list li[data-reference="map-layout-2"]')!;
    act(() => row.querySelector<HTMLAnchorElement>('a[data-topic-msg]')!.click());

    expect(host.querySelector('#topic-timeline')?.hasAttribute('open')).toBe(false);
    expect(host.querySelector('[data-topic-panel="growth"]')).not.toBeNull();
    expect(host.querySelector('#fruit-6')?.hasAttribute('data-current')).toBe(true);
    expect(host.querySelector('#fruit-2')?.hasAttribute('data-current')).toBe(false);
    expect(host.querySelectorAll('.ib-tt-canopy-fruit[data-current]')).toHaveLength(1);
    expect(host.querySelector('#preview-title')?.textContent).toBe('Compare the two map layouts');

    // The row's own hand-off is untouched: it opens the native Artifacts surface.
    act(() => host.querySelector<HTMLButtonElement>('#timeline-control')!.click());
    act(() => host.querySelector<HTMLButtonElement>('#timeline-list li[data-reference="map-layout-2"] [data-open-artifact]')!.click());
    expect(openedArtifacts).toBe(1);
  });

  test('two attachments on one message keep distinct Timeline rows and each row highlights its own fruit', () => {
    const host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
    const thread = {
      thread_id: 'thr_two_files',
      title: 'Two files',
      subject: 'Two files',
      status: 'open',
      project: { id: 'prj_1', name: 'trail-guide', root: '/synthetic/trail-guide' },
      messages: [
        {
          id: 'msg_two_files',
          thread_id: 'thr_two_files',
          author: { kind: 'agent', name: 'Field Agent', session: 'sess_1' },
          body: 'Two synthetic notes are attached.',
          created_at: '2026-06-24T09:00:00Z',
          attachments: [
            { id: 'att_a', name: 'a-notes.md', path: '/synthetic/a-notes.md', kind: 'text', size: 10 },
            { id: 'att_b', name: 'b-notes.md', path: '/synthetic/b-notes.md', kind: 'text', size: 12 },
          ],
        },
      ],
    } as unknown as InboxThread;
    const attachments = [
      { id: 'att_a', message_id: 'msg_two_files', name: 'a-notes.md', path: 'a-notes.md', kind: 'text', size: 10, media_type: 'text/plain', sent_at: '2026-06-24T09:00:00Z' },
      { id: 'att_b', message_id: 'msg_two_files', name: 'b-notes.md', path: 'b-notes.md', kind: 'text', size: 12, media_type: 'text/plain', sent_at: '2026-06-24T09:00:00Z' },
    ] as unknown as InboxAttachmentState[];
    act(() => {
      root!.render(
        <InboxFileSourceProvider source={INBOX_FILE_SOURCE}>
          <ThreadTopicTreeSlot
            thread={thread}
            attachments={attachments}
            inlineImages={[]}
            view="growth"
            onViewChange={() => {}}
            onBackToThread={() => {}}
            onOpenMessageInThread={() => {}}
            onOpenArtifacts={() => {}}
          />
        </InboxFileSourceProvider>,
      );
    });

    act(() => host.querySelector<HTMLButtonElement>('#timeline-control')!.click());
    const rows = [...host.querySelectorAll<HTMLElement>('#timeline-list li[data-reference]')];
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.dataset.reference)).size).toBe(2);
    const target = rows[1]!;
    const reference = target.dataset.reference!;
    act(() => target.querySelector<HTMLAnchorElement>('a[data-topic-msg]')!.click());

    const current = [...host.querySelectorAll<HTMLElement>('.ib-tt-canopy-fruit[data-current]')];
    expect(current).toHaveLength(1);
    expect(current[0]!.dataset.reference).toBe(reference);
    expect(host.querySelector('#preview-title')?.textContent).toBe('Two synthetic notes are attached.');
  });

  test('mixed-input Escape dismisses Growth tooltip persistently until explicit active re-entry', () => {
    const { host } = mountTopicTree();
    act(() => host.querySelector<HTMLButtonElement>('#view-growth')!.click());

    const fruitBtn = host.querySelector<HTMLButtonElement>('#fruit-1')!;
    const item = fruitBtn.closest<HTMLElement>('.ib-tt-canopy-item')!;

    // Simulate keyboard focus + hover simultaneously.
    act(() => {
      fruitBtn.focus();
      item.dispatchEvent(new Event('focusin', { bubbles: true }));
      item.dispatchEvent(new Event('pointerenter', { bubbles: false }));
    });
    expect(item.hasAttribute('data-tip-dismissed')).toBe(false);

    // Press Escape: must dismiss tooltip, preventDefault (so parent Escape ladder does not close Topic Tree), and keep focus.
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.dispatchEvent(esc);
    });
    expect(item.hasAttribute('data-tip-dismissed')).toBe(true);
    expect(esc.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(fruitBtn);

    // Regression guard: pointerleave / focusout must NOT clear data-tip-dismissed prematurely.
    act(() => {
      item.dispatchEvent(new Event('pointerleave', { bubbles: false }));
      item.dispatchEvent(new Event('focusout', { bubbles: true }));
    });
    expect(item.hasAttribute('data-tip-dismissed')).toBe(true);

    // Active re-entry clears dismissal so tooltip can display again.
    act(() => {
      item.dispatchEvent(new Event('pointerenter', { bubbles: false }));
    });
    expect(item.hasAttribute('data-tip-dismissed')).toBe(false);
  });

  test('toolbars keep roving-tabindex arrows and Topic Timeline filters, jumps and exports full Markdown', () => {
    const exported: { md: string; file: string }[] = [];
    let openedArtifacts = 0;
    const { host } = mountTopicTree({
      onExport: (md, file) => exported.push({ md, file }),
      onOpenArtifacts: () => (openedArtifacts += 1),
    });

    // Toolbar roving keyboard navigation on #view-choice.
    const toolbar = host.querySelector<HTMLElement>('#view-choice')!;
    expect(toolbar.getAttribute('role')).toBe('toolbar');
    expect(toolbar.getAttribute('focusgroup')).toBe('toolbar wrap');
    const listBtn = host.querySelector<HTMLButtonElement>('#view-list')!;
    const treeBtn = host.querySelector<HTMLButtonElement>('#view-tree')!;
    act(() => listBtn.focus());
    act(() => {
      listBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(treeBtn);

    // Open Topic Timeline, filter to Artifacts (7/30), verify #6 row, and export all 30 entries.
    act(() => host.querySelector<HTMLButtonElement>('#timeline-control')!.click());
    expect(host.querySelectorAll('#timeline-list > li')).toHaveLength(30);
    act(() => host.querySelector<HTMLButtonElement>('[data-timeline-kind="Artifact"]')!.click());
    expect(host.querySelectorAll('#timeline-list > li')).toHaveLength(7);
    expect(host.querySelector('#timeline-count')?.textContent).toBe('7/30');

    // Duplicate provenance stays per row: #6 (map-layout, second print-notes reference) is distinct from #2.
    const row6 = host.querySelector<HTMLElement>('[data-reference="map-layout-2"]')!;
    expect(row6).not.toBeNull();
    expect(host.querySelector('[data-reference="print-proof-1"]')).not.toBeNull();

    act(() => host.querySelector<HTMLButtonElement>('#timeline-export')!.click());
    expect(exported).toHaveLength(1);
    expect(exported[0]!.file).toBe('trail-signage-pilot-timeline.md');
    expect(exported[0]!.md.match(/^- /gm)?.length).toBe(30);

    // A timeline artifact jumps to the thread's native Artifacts surface.
    act(() => host.querySelector<HTMLButtonElement>('[data-open-artifact="map-layout-2"]')!.click());
    expect(openedArtifacts).toBe(1);
    expect(host.querySelector('#topic-timeline')?.hasAttribute('open')).toBe(false);
  });

  test('Escape inside Topic Timeline closes only the modal and Back to source restores List focus', () => {
    const { host } = mountTopicTree();
    let outerEscaped = false;
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) outerEscaped = true;
    };
    window.addEventListener('keydown', onWindowKey);
    try {
      // Select a message in List view, verify preview updates, then click Back to source.
      const legendLink = host.querySelector<HTMLAnchorElement>('#entry-q-legend')!;
      act(() => legendLink.click());
      expect(host.querySelector('#preview-title')?.textContent).toBe('Where should the trail legend go?');

      // Collapse all branches, then Back to source re-opens the branch and returns focus.
      act(() => host.querySelector<HTMLButtonElement>('#fold')!.click());
      expect(host.querySelectorAll('#branches details[open]')).toHaveLength(0);
      act(() => host.querySelector<HTMLButtonElement>('#preview-back')!.click());
      expect(host.querySelectorAll('#branches details[open]').length).toBeGreaterThan(0);

      act(() => host.querySelector<HTMLButtonElement>('#timeline-control')!.click());
      const dlg = host.querySelector<HTMLDialogElement>('#topic-timeline')!;
      expect(dlg.open).toBe(true);

      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        dlg.dispatchEvent(esc);
      });
      expect(esc.defaultPrevented).toBe(true);
      expect(outerEscaped).toBe(false);
      expect(dlg.open).toBe(false);
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }

    // Light/dark theme class toggle preserves rendered DOM structure cleanly.
    document.documentElement.classList.add('dark');
    expect(host.querySelector('[data-topic-tree-view]')).not.toBeNull();
    document.documentElement.classList.remove('dark');
    document.documentElement.classList.add('light');
    expect(host.querySelector('[data-topic-tree-view]')).not.toBeNull();
  });

  test('ThreadTopicTreeSlot bridges a linked machine InboxThread with native artifacts and message focus', () => {
    const host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);

    const peerThread: InboxThread = {
      thread_id: 'thr_synthetic_peer_01',
      title: 'Synthetic peer trail review',
      status: 'open',
      project: { key: 'proj_trail', name: 'trail-guide', cwd: '/synthetic/trail-guide' },
      origin: { machine_id: 'peer_machine_b', machine_name: 'Linked workstation' },
      messages: [
        {
          id: 'msg_root',
          thread_id: 'thr_synthetic_peer_01',
          author: { kind: 'agent', name: 'Field Agent', session: 'sess_1' },
          body: 'Opening review with an inline preview.\n```html\n<article><h1>Trail Card</h1></article>\n```',
          created_at: '2026-06-24T09:00:00Z',
          questions: [{ key: 'q_sign', prompt: 'Approve sign palette?', state: 'open', options: [] }],
          attachments: [],
        },
        {
          id: 'msg_reply',
          thread_id: 'thr_synthetic_peer_01',
          reply_to: 'msg_root',
          author: { kind: 'user', name: 'You' },
          body: 'Uploaded a synthetic swatch photo for comparison.',
          created_at: '2026-06-24T10:15:00Z',
          attachments: [{ id: 'att_swatch', name: 'swatch.png', path: '/synthetic/swatch.png', kind: 'image', size: 1024 }],
        },
      ],
    } as unknown as InboxThread;

    const peerAttachments: InboxAttachmentState[] = [
      {
        id: 'att_swatch',
        message_id: 'msg_reply',
        name: 'swatch.png',
        path: '/synthetic/swatch.png',
        kind: 'image',
        size: 1024,
        status: 'ready',
      } as unknown as InboxAttachmentState,
    ];

    const openedInThread: string[] = [];
    const views: string[] = [];
    let backed = 0;
    let openedArtifacts = 0;
    const peerFileSource = {
      ...INBOX_FILE_SOURCE,
      imageUrl: (att: InboxAttachmentState) => `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>#${att.id}`,
    };

    act(() => {
      root!.render(
        <InboxFileSourceProvider source={peerFileSource}>
          <ThreadTopicTreeSlot
            thread={peerThread}
            attachments={peerAttachments}
            inlineImages={[]}
            view="growth"
            onViewChange={(v) => views.push(v)}
            onBackToThread={() => { backed += 1; }}
            onOpenMessageInThread={(id) => openedInThread.push(id)}
            onOpenArtifacts={() => { openedArtifacts += 1; }}
          />
        </InboxFileSourceProvider>,
      );
    });

    // Growth names both artifacts (inline HTML block and the peer image attachment).
    expect(host.querySelectorAll('.ib-tt-canopy-fruit')).toHaveLength(2);
    expect(host.querySelector('[data-topic-panel="growth"]')).not.toBeNull();

    // Native artifacts, open in thread and Back to thread callbacks fire cleanly.
    act(() => host.querySelector<HTMLButtonElement>('#artifacts-control')!.click());
    expect(openedArtifacts).toBe(1);
    act(() => host.querySelector<HTMLButtonElement>('[data-open-in-thread]')!.click());
    expect(openedInThread).toHaveLength(1);
    act(() => host.querySelector<HTMLButtonElement>('[data-topic-tree-back]')!.click());
    expect(backed).toBe(1);
    act(() => host.querySelector<HTMLButtonElement>('#view-list')!.click());
    expect(views).toEqual(['list']);
  });

  test('thread wiring opens Topic Tree instead of Artifacts, clears the other view, and keeps the view on the route', () => {
    const went: Record<string, unknown>[] = [];
    const closed: Record<string, unknown>[] = [];
    const base = { page: 'inbox', thread: 'msg_1', artifacts: true, links: true } as Record<string, unknown>;
    const props = topicTreeRouteProps({ current: base } as never, (next) => went.push(next as never), (next) => closed.push(next as never));

    expect(props.topicTree).toBe(false);
    expect(props.topicView).toBe('list');
    act(() => props.onTopicTree(true));
    expect(went.at(-1)).toMatchObject({ thread: 'msg_1', topicTree: true, topicView: 'list', artifacts: false, links: false, msg: null });
    act(() => props.onTopicTree(false));
    expect(closed.at(-1)).toMatchObject({ thread: 'msg_1', topicTree: false, topicView: undefined });

    // A route already on Growth keeps it, and a view change is written to the address in place
    // (the address is already this thread's, as it is in the open window).
    location.hash = '#thread=msg_1&topic-tree&topic-view=growth';
    const growth = topicTreeRouteProps({ current: { ...base, topicTree: true, topicView: 'growth' } } as never, () => {}, () => {});
    expect(growth.topicTree).toBe(true);
    expect(growth.topicView).toBe('growth');
    act(() => growth.onTopicView('tree'));
    expect(location.hash).toContain('topic-tree');
    expect(location.hash).toContain('topic-view=tree');
  });

  test('unmounting the tree returns focus to the header button that opened it', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const opener = document.createElement('button');
    opener.textContent = 'Topic tree';
    document.body.appendChild(opener);
    root = createRoot(host);
    act(() => {
      root!.render(
        <InboxFileSourceProvider source={INBOX_FILE_SOURCE}>
          <ThreadTopicTreeSlot
            thread={{ thread_id: 'thr_focus', subject: 'Focus', project: { id: 'prj_focus', name: 'trail-guide', root: '/synthetic/trail-guide' }, messages: [{ id: 'msg_focus', thread_id: 'thr_focus', author: { kind: 'agent', name: 'Field Agent' }, body: 'One message.', created_at: '2026-06-24T09:00:00Z' }] } as unknown as InboxThread}
            attachments={[]}
            inlineImages={[]}
            view="list"
            onViewChange={() => {}}
            onBackToThread={() => {}}
            onOpenMessageInThread={() => {}}
            onOpenArtifacts={() => {}}
            exitFocusRef={{ current: opener }}
          />
        </InboxFileSourceProvider>,
      );
    });
    act(() => root!.unmount());
    root = null;
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  test('same-message link keys stay stable on removal and reorder instead of reassigning highlight', () => {
    const host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);

    const urlA = 'https://example.com/field-notes/16relmh';
    const urlB = 'https://example.com/field-notes/d62j34';

    const renderBody = (body: string) => {
      const thread = {
        thread_id: 'thr_refresh_links',
        title: 'Refresh link identity',
        subject: 'Refresh link identity',
        status: 'open',
        project: { id: 'prj_1', name: 'trail-guide', root: '/synthetic/trail-guide' },
        messages: [
          {
            id: 'parts',
            thread_id: 'thr_refresh_links',
            author: { kind: 'agent', name: 'Field Agent', session: 'sess_1' },
            body,
            created_at: '2026-06-24T09:00:00Z',
          },
        ],
      } as unknown as InboxThread;
      act(() => {
        root!.render(
          <InboxFileSourceProvider source={INBOX_FILE_SOURCE}>
            <ThreadTopicTreeSlot
              thread={thread}
              attachments={[]}
              inlineImages={[]}
              view="growth"
              onViewChange={() => {}}
              onBackToThread={() => {}}
              onOpenMessageInThread={() => {}}
              onOpenArtifacts={() => {}}
            />
          </InboxFileSourceProvider>,
        );
      });
    };

    const currentReferences = () =>
      [...host.querySelectorAll<HTMLElement>('.ib-tt-canopy-fruit[data-current]')].map((el) => el.dataset.reference);

    renderBody(`[16relmh](${urlA})\n\n[d62j34](${urlB})`);
    const fruitA = host.querySelector<HTMLElement>('#fruit-1')!;
    const fruitB = host.querySelector<HTMLElement>('#fruit-2')!;
    const refA = fruitA.dataset.reference!;
    const refB = fruitB.dataset.reference!;
    expect(refA).not.toBe(refB);
    act(() => fruitA.click());
    expect(currentReferences()).toEqual([refA]);

    // Remove the sibling: the surviving link keeps its own key and highlight clears (never reassigns).
    renderBody(`[d62j34](${urlB})`);
    expect(currentReferences()).toEqual([]);
    const survivor = host.querySelector<HTMLElement>('#fruit-1')!;
    expect(survivor.dataset.reference).toBe(refB);

    // Mirror case: reorder, then remove the other sibling; the selected survivor keeps its highlight.
    renderBody(`[16relmh](${urlA})\n\n[d62j34](${urlB})`);
    act(() => host.querySelector<HTMLElement>('#fruit-2')!.click());
    expect(currentReferences()).toEqual([refB]);
    renderBody(`[d62j34](${urlB})\n\n[16relmh](${urlA})`);
    expect(currentReferences()).toEqual([refB]);
    renderBody(`[d62j34](${urlB})`);
    expect(currentReferences()).toEqual([refB]);
  });
});
