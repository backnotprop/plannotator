/**
 * A diagram in a thread (DOM_TESTS=1 for the drawing): no Ask AI and no second reply box on it; a part's Reply quotes
 * the part into the thread's own reply box, as ↩ quotes words selected in a message.
 *
 * Failures to catch: Ask AI or its drawer back on a thread's drawing; Reply missing where the thread view lends its
 * reply box, or shown where it does not; the quote not naming the part first, or losing the drawing's file; Side's
 * action going without its source, or, for a drawing in a message's words, without the person's comment on the part.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState, InboxThread } from '@plannotator/core/inbox-types';
import type { Annotation } from '@plannotator/ui/types';
import type { NativeDiagramPartScope } from '@plannotator/ui/components/diagram/NativeDiagramBlock';
import { diagramPartActions, diagramPartQuote } from './diagramPartActions';

const hasDom = typeof document !== 'undefined';
const part = { kind: 'link', id: 'dispatch', title: 'Dispatch', from: 'queue', to: 'worker', refs: [] } as unknown as NativeDiagramPartScope['part'];
const scope = { part, title: 'Delivery pipeline', assetId: 'delivery-flow', description: '', label: 'Diagram link', text: 'Dispatch', diagramScope: '', detail: 'details' };

test('a part is quoted with itself first, then its drawing and where the drawing came from', () => {
  expect(diagramPartQuote(scope, 'Diagram file: /work/delivery.diagram.json')).toBe([
    'link: Dispatch (dispatch)', 'Connection: queue → worker', 'Diagram: Delivery pipeline', 'Asset: delivery-flow',
    'Diagram file: /work/delivery.diagram.json',
  ].join('\n'));
});

test('the person sees the part and its drawing; the agent still gets the ids and the file', async () => {
  const { quoteLineText } = await import('../replyQuote');
  const uuid = '5d0c2a1e-7b1f-4a52-9a43-0c9a3d6f1a10';
  const file = '/work/harbor/checkout-flow.diagram.json';
  const panel = { kind: 'panel', id: 'p1', title: 'Cart (v2)', refs: [] } as unknown as NativeDiagramPartScope['part'];
  const sent = diagramPartQuote({ part: panel, title: 'harbor: how a checkout moves', assetId: uuid }, `Diagram file: ${file}\nAttachment: att_1`);
  const message = { author: { kind: 'agent' }, body: 'Here is the flow.' } as Parameters<typeof quoteLineText>[0];
  const shown = quoteLineText(message, sent);
  expect(shown).toBe('Cart (v2) · harbor: how a checkout moves');
  expect(shown).not.toContain(uuid);
  expect(shown).not.toContain(file);
  expect(sent.split('\n')[0]).toBe('panel: Cart (v2) (p1)');
  expect(sent).toContain(`Asset: ${uuid}`);
  expect(sent).toContain(`Diagram file: ${file}`);
  // A connection, and words a person selected, keep their own lines.
  expect(quoteLineText(message, diagramPartQuote(scope, ''))).toBe('Dispatch · Delivery pipeline');
  expect(quoteLineText(message, 'panel: words a person selected')).toBe('“panel: words a person selected”');
});

test('Reply only where the thread lends its reply box; Side, where the thread has one, with its source', () => {
  expect(diagramPartActions('', {})).toBeUndefined();
  const quoted: string[] = [];
  const sides: [string, string | undefined][] = [];
  const actions = diagramPartActions('from the message', { quote: w => quoted.push(w), side: (w, s) => sides.push([w, s]), sideButton: { label: 'Side chat with Claude' } }, '[Quoted from a message.]')!;
  expect(actions.map(a => [a.label, !!a.iconOnly])).toEqual([['Reply', false], ['Side chat with Claude', true]]);
  actions[0]!.onPart(scope);
  actions[1]!.onPart(scope);
  expect(quoted[0]).toStartWith('link: Dispatch (dispatch)\n');
  expect(quoted[0]).toEndWith('\nfrom the message');
  expect(sides).toEqual([['Dispatch', '[Quoted from a message.]\ndetails']]);
});

describe.if(hasDom)('a diagram attached to a thread’s message', () => {
  let root: Root | null = null;
  let host: HTMLElement;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = null;
    host?.remove();
    document.body.innerHTML = '';
  });

  test('a drawing in a message’s words: Side carries the person’s comment on the part’s words, as before', async () => {
    const { MessageBody } = await import('../components/Thread');
    const { NativeDiagramBlock } = await import('@plannotator/ui/components/diagram/NativeDiagramBlock');
    const { NativeDiagramBlockContext } = await import('@plannotator/ui/components/diagram/nativeDiagramEnabled');
    const spec = JSON.stringify({ id: 'delivery-flow', title: 'Delivery pipeline', columns: [
      { id: 'queue', title: 'Queue', refs: [{ kind: 'file', title: 'Queue implementation', path: 'src/queue.ts', start: 1 }] },
      { id: 'worker', title: 'Worker' },
    ] });
    const message = {
      id: 'msg_01K7DIAGRAMSIDE0000000001', project_id: 'prj_1', thread_id: 'msg_01K7DIAGRAMSIDE0000000001', reply_to: null,
      author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' }, subject: 'Delivery', subject_question: null,
      body: `Here is the flow from the Queue.\n\n\`\`\`plannotator-diagram\n${spec}\n\`\`\`\n`, created_at: '2026-12-02T10:00:00.000Z',
      resolved_at: null, idempotency_key: null, attachments: [], questions: [],
    } as unknown as Parameters<typeof MessageBody>[0]['message'];
    const comment = { id: 'ann_1', blockId: 'block-0', startOffset: 0, endOffset: 5, type: 'COMMENT', text: 'Too slow under load', originalText: 'Queue', createdA: 1 } as unknown as Annotation;
    const sides: [string, string | undefined][] = [];
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<NativeDiagramBlockContext.Provider value={NativeDiagramBlock}>
      <MessageBody message={message} projectRoot="/work" onOpenAttachment={() => {}} readOnly={false} answers={new Map()} onPick={() => {}} footerFor={() => null}
        comments={{ annotations: [comment], onSave: async () => true, onSide: (words, source) => void sides.push([words, source]) }} />
    </NativeDiagramBlockContext.Provider>));
    const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name);
    // The thread's drawing is a poster: it opens large, where its parts are.
    for (let i = 0; i < 200 && !host.querySelector('.ndr-poster'); i++) await act(() => new Promise(r => setTimeout(r, 10)));
    await act(async () => host.querySelector<HTMLButtonElement>('.ndr-poster')!.click());
    for (let i = 0; i < 200 && !button('panel Queue, 1 reference'); i++) await act(() => new Promise(r => setTimeout(r, 10)));
    await act(async () => button('panel Queue, 1 reference')!.click());
    const side = [...document.querySelectorAll<HTMLButtonElement>('.ndr-card button')].find(b => b.getAttribute('aria-label')?.startsWith('Side'))!;
    await act(async () => side.click());
    expect(sides).toHaveLength(1);
    expect(sides[0]![0]).toBe('Queue');
    expect(sides[0]![1]).toContain(`[Quoted from Claude Code's message ${message.id}`);
    expect(sides[0]![1]).toContain('The person\'s comment on these words: "Too slow under load"');
  });

  test('offers Reply, which quotes the part into the reply box, and no Ask AI', async () => {
    const { InlineDiagrams } = await import('../components/InlineDiagrams');
    const { DiagramThreadScope, useDiagramQuoteHost } = await import('./DiagramThreadScope');
    const { NativeDiagramBlock } = await import('@plannotator/ui/components/diagram/NativeDiagramBlock');
    const { NativeDiagramBlockContext } = await import('@plannotator/ui/components/diagram/nativeDiagramEnabled');
    const { INBOX_FILE_SOURCE, InboxFileSourceProvider } = await import('../fileSource');
    const attachment: InboxAttachmentState = {
      id: 'att_delivery', name: 'delivery.diagram.json', path: '/work/delivery.diagram.json', kind: 'plannotator-diagram',
      message_id: 'msg_sender', sent_sha256: 'a'.repeat(64), named_path: null, size: 40, sent_at: '', sent_mtime: '',
      changed_since_sent: false, unavailable: null, current: null,
    };
    const text = JSON.stringify({ id: 'delivery-flow', title: 'Delivery pipeline', columns: [
      { id: 'queue', title: 'Queue', refs: [{ kind: 'file', title: 'Queue implementation', path: 'src/queue.ts', start: 1 }] },
      { id: 'worker', title: 'Worker' },
    ] });
    const source = { ...INBOX_FILE_SOURCE, view: async () => ({ serverSession: '', attachment, version: attachment.sent_sha256!, text, html: null }) };
    const thread = { thread_id: 'thr_delivery', messages: [] } as unknown as InboxThread;
    const quotes: [string, string][] = [];
    function ThreadView({ children }: { children: ReactNode }) {
      // The thread view: ↩ may quote the sender's message.
      useDiagramQuoteHost(id => id === 'msg_sender', (id, words) => quotes.push([id, words]));
      return <>{children}</>;
    }
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<InboxFileSourceProvider source={source}>
      <DiagramThreadScope scope={{ paneId: 'main', active: true }} thread={thread} showToast={() => {}} afterWrite={async () => {}}>
        <ThreadView>
          <NativeDiagramBlockContext.Provider value={NativeDiagramBlock}>
            <InlineDiagrams files={[attachment]} records={[]} readOnly={false} onSaved={() => {}} />
          </NativeDiagramBlockContext.Provider>
        </ThreadView>
      </DiagramThreadScope>
    </InboxFileSourceProvider>));
    const button = (name: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name);
    const wait = async (check: () => unknown) => { for (let i = 0; i < 200 && !check(); i++) await act(() => new Promise(r => setTimeout(r, 10))); };
    // In the thread: a poster, one button that opens the drawing large, with nothing on it (no parts, no Ask AI).
    await wait(() => host.querySelector('.ndr-poster'));
    const poster = host.querySelector<HTMLButtonElement>('.ndr-poster')!;
    expect(poster.getAttribute('aria-label')).toBe('Expand diagram');
    expect(host.querySelector('[data-native-focus], [data-diagram-zoom-strip], [data-native-ref-badge]')).toBeNull();
    expect(button('Ask AI')).toBeUndefined();
    const open = async () => {
      await act(async () => poster.click());
      await wait(() => button('panel Queue, 1 reference'));
      return document.querySelector('[data-diagram-popout]')!;
    };
    let popout = await open();
    expect(popout.querySelector('[data-native-ask]')).toBeNull();
    await act(async () => button('panel Queue, 1 reference', popout)!.click());
    // The part's card is a small popover: its title, its file as a link, Reply and Comment as icons.
    const card = popout.querySelector('.ndr-card[data-compact]')!;
    expect(card.querySelector('.ndr-compact-title')?.textContent).toBe('Queue');
    expect([...card.querySelectorAll('.ndr-compact-refs .ndr-link')].map(l => l.textContent)).toEqual(['Queue implementation']);
    expect([...card.querySelectorAll('.ndr-compact-actions button')].map(b => [b.getAttribute('aria-label'), b.textContent])).toEqual([['Reply', ''], ['Comment', '']]);
    expect(card.querySelector('.ndr-summary, .ndr-references')).toBeNull();
    await act(async () => button('Reply', card)!.click());
    expect(quotes).toHaveLength(1);
    expect(quotes[0]![0]).toBe('msg_sender');
    expect(quotes[0]![1].split('\n').slice(0, 3)).toEqual(['panel: Queue (queue)', 'Diagram: Delivery pipeline', 'Asset: delivery-flow']);
    expect(quotes[0]![1]).toContain('Diagram file: /work/delivery.diagram.json');
    // The reply box is the thread's: the drawing opened large closes for it.
    expect(document.querySelector('.ndr-card')).toBeNull();
    expect(document.querySelector('[data-diagram-popout]')).toBeNull();
    // The reply box's quote line shows the part and its drawing, not the words the agent gets.
    const { ReplyQuoteLine } = await import('../components/ReplyQuote');
    const line = document.body.appendChild(document.createElement('div'));
    const lineRoot = createRoot(line);
    const sender = { id: 'msg_sender', author: { kind: 'agent', name: 'Claude Code' }, body: 'The drawing.', created_at: '2026-12-02T10:42:00.000Z' } as unknown as Parameters<typeof ReplyQuoteLine>[0]['message'];
    await act(async () => lineRoot.render(<ReplyQuoteLine message={sender} words={quotes[0]![1]} phone={false} onRemove={() => {}} />));
    expect(line.textContent).toContain('Queue · Delivery pipeline');
    expect(line.textContent).not.toContain('/work/delivery.diagram.json');
    expect(line.textContent).not.toContain('(queue)');
    await act(async () => lineRoot.unmount());
    line.remove();
    // A part with nothing to show gets the same small card, not its editor at once; its Comment opens the editor.
    popout = await open();
    await act(async () => button('panel Worker', popout)!.click());
    const bare = popout.querySelector('.ndr-card[data-compact]')!;
    expect(bare.querySelector('textarea')).toBeNull();
    expect(bare.querySelector('.ndr-compact-refs')).toBeNull();
    expect([...bare.querySelectorAll('.ndr-compact-actions button')].map(b => b.getAttribute('title'))).toEqual(['Reply', 'Comment']);
    expect(button('Ask AI')).toBeUndefined();
    await act(async () => button('Comment', bare)!.click());
    expect(popout.querySelector('.ndr-card textarea')).not.toBeNull();
    expect(popout.querySelector('.ndr-card .ndr-card-head strong')?.textContent).toBe('Worker');
  });
});
