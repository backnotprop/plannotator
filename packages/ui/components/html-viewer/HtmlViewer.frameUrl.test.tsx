/**
 * HtmlViewer `frameUrl` (DOM-gated): the host serves the frame document.
 *
 * Guards: the host is handed the same document the srcdoc would carry (the
 * page and the inline annotation bridge), and the frame loads the URL it
 * answers with the srcdoc frame's sandbox and no `srcdoc`, never falling back
 * to one (it would load under the host page's policy); a page the host says
 * is gone is asked for again, at most twice per document (a page posting
 * "gone" after every `ready` cannot loop it); with no prop the frame
 * is a srcdoc, unchanged.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { buildEmbedDocument, embedViewSources, SERVED_FRAME_GONE } from '@plannotator/core/html-embed';

const hasDom = typeof document !== 'undefined';
const htmlViewerModule = hasDom ? await import('./HtmlViewer') : null;
const bridgeModule = hasDom ? await import('./bridge-script') : null;

const mountedRoots: Array<{ unmount: () => void }> = [];

afterEach(async () => {
  if (!hasDom) return;
  await act(async () => {
    for (const root of mountedRoots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

const PAGE = '<html><head><title>t</title></head><body><p id="target">Target</p></body></html>';

async function frameFor(frameUrl?: (document: string) => Promise<string | null>, rawHtml = PAGE): Promise<HTMLIFrameElement> {
  const HtmlViewer = htmlViewerModule!.HtmlViewer;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  mountedRoots.push(root);
  await act(async () => {
    root.render(
      <HtmlViewer
        rawHtml={rawHtml}
        annotations={[]}
        onAddAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="selection"
        inputMethod="pinpoint"
        frameUrl={frameUrl}
      />,
    );
  });
  return host.querySelector<HTMLIFrameElement>('iframe')!;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe.if(hasDom)('HtmlViewer frameUrl', () => {
  test('the host gets the srcdoc document and the frame loads its URL, sandboxed, with no srcdoc', async () => {
    const documents: string[] = [];
    const frame = await frameFor(async (document) => {
      documents.push(document);
      return 'about:blank#served';
    });
    await settle();
    expect(documents.length).toBe(1);
    expect(documents[0]).toContain('<p id="target">Target</p>');
    // The inline bridge rides the served document, so annotation works as in a srcdoc.
    expect(documents[0]).toContain(bridgeModule!.BRIDGE_SCRIPT.slice(0, 200));
    // The address the host gave, with this load's link key (linkGuard.ts).
    expect(frame.getAttribute('src')).toMatch(/^about:blank\?__pnk=[0-9a-f]{32}#served$/);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-modals');
    expect(frame.hasAttribute('srcdoc')).toBe(false);
  });

  test("the document the host gets still declares an embed's sites in its head", async () => {
    const documents: string[] = [];
    const embed = buildEmbedDocument('<meta name="plannotator-view" content="https://a.example"><p>page</p>', { closeHead: true });
    await frameFor(async (document) => {
      documents.push(document);
      return 'about:blank#served';
    }, embed);
    await settle();
    expect(embedViewSources(documents[0]!)).toEqual(['https://a.example']);
  });

  test('parking a served frame removes its document and returns with a fresh link key and no upload', async () => {
    const HtmlViewer = htmlViewerModule!.HtmlViewer;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    mountedRoots.push(root);
    let uploads = 0;
    const frameUrl = async () => `about:blank#page-${++uploads}`;
    const draw = (parkFrame: boolean) => act(async () => {
      root.render(<HtmlViewer rawHtml={PAGE} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}}
        selectedAnnotationId={null} mode="selection" inputMethod="pinpoint" frameUrl={frameUrl} parkFrame={parkFrame} />);
    });
    await draw(false);
    const first = host.querySelector('iframe')!.src;
    await draw(true);
    expect(host.querySelector('iframe')).toBeNull();
    await draw(false);
    const restored = host.querySelector('iframe')!;
    expect(restored.src).toContain('#page-1');
    expect(restored.src).not.toBe(first);
    expect(restored.hasAttribute('srcdoc')).toBe(false);
    expect(uploads).toBe(1);
  });

  test('no URL (or a failure): an empty frame, never a srcdoc', async () => {
    const none = await frameFor(async () => null);
    await settle();
    expect(none.hasAttribute('srcdoc')).toBe(false);
    expect(none.hasAttribute('src')).toBe(false);
    const failed = await frameFor(async () => {
      throw new Error('down');
    });
    await settle();
    expect(failed.hasAttribute('srcdoc')).toBe(false);
    expect(failed.hasAttribute('src')).toBe(false);
  });

  test('a page the host says is gone is asked for again, at most twice in a row', async () => {
    let asked = 0;
    const frame = await frameFor(async () => {
      asked += 1;
      return `about:blank#served-${asked}`;
    });
    await settle();
    expect(asked).toBe(1);
    const gone = async () => {
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { data: { type: SERVED_FRAME_GONE }, source: frame.contentWindow }));
      });
      await settle();
    };
    await gone();
    expect(asked).toBe(2);
    expect(frame.getAttribute('src')).toMatch(/^about:blank\?__pnk=[0-9a-f]{32}#served-2$/);
    await gone();
    await gone();
    expect(asked).toBe(3);
  });

  test("the page's own script cannot loop it: gone after every ready still asks at most twice", async () => {
    let asked = 0;
    const frame = await frameFor(async () => {
      asked += 1;
      return `about:blank#served-${asked}`;
    });
    await settle();
    expect(asked).toBe(1);
    const post = async (data: unknown) => {
      await act(async () => {
        window.dispatchEvent(new MessageEvent('message', { data, source: frame.contentWindow }));
      });
      await settle();
    };
    const ready = { type: 'plannotator-bridge-ready', protocolVersion: bridgeModule!.BRIDGE_PROTOCOL_VERSION };
    await post({ type: SERVED_FRAME_GONE });
    await post(ready);
    await post({ type: SERVED_FRAME_GONE });
    await post(ready);
    await post({ type: SERVED_FRAME_GONE });
    // The first load plus two asks for "gone", never a third.
    expect(asked).toBe(3);
  });

  test('with no prop the frame is a srcdoc, as before', async () => {
    const frame = await frameFor();
    expect(frame.getAttribute('srcdoc')).toContain('<p id="target">Target</p>');
    expect(frame.hasAttribute('src')).toBe(false);
  });
});
