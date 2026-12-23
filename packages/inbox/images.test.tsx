/**
 * Images in a message (#1813): a message body drawn by ui's Viewer
 * the way the thread draws it (images based on the message) asks the Inbox's
 * per-message route for a relative or absolute image, markdown and HTML
 * alike, and never the bare `/api/image` the Inbox does not serve.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resetImageSrcResolver, setImageSrcResolver } from '@plannotator/ui/components/ImageThumbnail';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { inboxImageSrcResolver, inboxMarkdownImageBase, inboxMessageImageBase } from './images';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const Viewer = (hasDom ? (await import('@plannotator/ui/components/Viewer')).Viewer : null) as typeof import('@plannotator/ui/components/Viewer')['Viewer'];

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetImageSrcResolver();
});

const ID = 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ';

test.skipIf(!hasDom)('a message image loads from /api/inbox/messages/<id>/image with the src as written', async () => {
  setImageSrcResolver(inboxImageSrcResolver);
  const body = [
    'The page after the fix:',
    '',
    '![after](.walkthrough/shots/after.png)',
    '',
    '<p><img src="/abs/shots/before.png" alt="before"></p>',
    '',
    '![remote](https://example.com/x.png)',
  ].join('\n');
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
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
        imageBaseDir={inboxMessageImageBase(ID)}
        answerOnly
        readOnly
      />,
    );
  });
  const src = (alt: string) => host!.querySelector<HTMLImageElement>(`img[alt="${alt}"]`)?.getAttribute('src');
  expect(src('after')).toBe(`/api/inbox/messages/${ID}/image?path=${encodeURIComponent('.walkthrough/shots/after.png')}`);
  expect(src('before')).toBe(`/api/inbox/messages/${ID}/image?path=${encodeURIComponent('/abs/shots/before.png')}`);
  // Remote images keep their URL (the window's CSP does not load them).
  expect(src('remote')).toBe('https://example.com/x.png');
});

test('the resolver routes only a message or Markdown attachment marker; anything else keeps the default URL', () => {
  expect(inboxImageSrcResolver('a.png', inboxMessageImageBase(ID))).toBe(`/api/inbox/messages/${ID}/image?path=a.png`);
  // An image inside an attached Markdown file loads from that attachment's route, for the version on screen (#2228).
  expect(inboxImageSrcResolver('shots/a b.png', inboxMarkdownImageBase('att_01K7Z', 'sent'))).toBe('/api/inbox/attachments/att_01K7Z/markdown-image?path=shots%2Fa%20b.png&version=sent');
  // One in a Markdown file a link in it opened: that document's own images, named by its path in the folder (#2230).
  expect(inboxImageSrcResolver('../a.png', inboxMarkdownImageBase('att_01K7Z', 'current', 'sub/peer notes.md'))).toBe('/api/inbox/attachments/att_01K7Z/markdown-image?path=..%2Fa.png&version=current&document=sub%2Fpeer%20notes.md');
  expect(inboxImageSrcResolver('a.png', 'inbox-message:../../evil')).toBe('/api/image?path=a.png&base=inbox-message%3A..%2F..%2Fevil');
  expect(inboxImageSrcResolver('a.png')).toBe('/api/image?path=a.png');
});

test.skipIf(!hasDom)('an artifact video passed during a scroll never requests its metadata', async () => {
  const { ArtifactVideo } = await import('./components/ArtifactsView');
  const original = globalThis.IntersectionObserver;
  let intersect: (visible: boolean) => void = () => {};
  class Observer {
    constructor(private callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      intersect = isIntersecting => this.callback([{ target, isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    disconnect() {}
  }
  try {
    globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
    host = document.createElement('div');
    host.className = 'ib-artbody';
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<ArtifactVideo src="/walkthrough.webm" onError={() => {}} />));
    const video = host.querySelector('video')!;
    expect(video.hasAttribute('src')).toBe(false);
    intersect(true);
    host.dispatchEvent(new Event('scroll'));
    intersect(false);
    await act(async () => { await Bun.sleep(200); });
    expect(video.hasAttribute('src')).toBe(false);
    intersect(true);
    await act(async () => { await Bun.sleep(200); });
    expect(video.getAttribute('src')).toBe('/walkthrough.webm#t=0.001');
  } finally {
    globalThis.IntersectionObserver = original;
  }
});
