/**
 * RenderedMarkdown's optional host seams (`resolveLocalLink`, `resolveImage`,
 * `headingAnchors`) must leave a host that passes none of them EXACTLY where
 * it was: the same DOM as rendering the blocks straight through BlockRenderer
 * (the component's body before the seams existed), raw-HTML media included,
 * and an enclosing LocalLinkContext provider still applies.
 *
 * DOM-gated (DOM_TESTS=1) and registered in .github/workflows/test.yml's
 * "Run UI seam-contract + DOM tests" step.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RenderedMarkdown } from './RenderedMarkdown';
import { BlockRenderer } from './BlockRenderer';
import { LocalLinkContext } from './LocalLinkContext';
import { InlineImageTagsContext } from './ImageResolverContext';
import { computeListIndices, groupBlocks, parseMarkdownToBlocks } from '../utils/parser';

const hasDom = typeof document !== 'undefined';

const DOC = [
  '# Title',
  '',
  'A [local doc](notes.md), a [web link](https://example.com), an [anchor](#title) and ![shot](img/a.png).',
  '',
  '- one',
  '- two',
  '',
  '<p><a href="other.md">raw link</a> <img src="img/b.png" srcset="img/b@2x.png 2x" alt="raw"></p>',
  '',
  '<picture><source srcset="img/dark.png"><img src="img/light.png" alt="themed"></picture>',
  '',
  '<video src="clip.mp4" poster="poster.png" controls></video>',
  '',
  '## Title',
  '',
].join('\n');

/** RenderedMarkdown's body as it was before the host seams. */
function Baseline({ markdown, className }: { markdown: string; className?: string }) {
  const groups = groupBlocks(parseMarkdownToBlocks(markdown));
  return (
    <div className={className}>
      {groups.map((group) =>
        group.type === 'list-group' ? (
          (() => {
            const indices = computeListIndices(group.blocks);
            return (
              <div key={group.key}>
                {group.blocks.map((block, i) => (
                  <BlockRenderer key={block.id} block={block} orderedIndex={indices[i]} />
                ))}
              </div>
            );
          })()
        ) : (
          <BlockRenderer key={group.block.id} block={group.block} />
        ),
      )}
    </div>
  );
}

describe.if(hasDom)('RenderedMarkdown host seams (DOM)', () => {
  let roots: Root[] = [];
  let hosts: HTMLElement[] = [];

  async function render(node: React.ReactElement): Promise<HTMLElement> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    hosts.push(host);
    await act(async () => {
      root.render(node);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    return host;
  }

  afterEach(async () => {
    for (const root of roots) await act(async () => root.unmount());
    for (const host of hosts) host.remove();
    roots = [];
    hosts = [];
  });

  test('a host passing no seam renders exactly as before', async () => {
    const before = await render(<Baseline markdown={DOC} className="md-compact" />);
    const after = await render(<RenderedMarkdown markdown={DOC} className="md-compact" />);
    expect(after.innerHTML).toBe(before.innerHTML);
    // Raw-HTML media untouched: srcset, <source> and <video> stay.
    expect(after.querySelector('img[srcset]')).not.toBeNull();
    expect(after.querySelector('picture source')).not.toBeNull();
    expect(after.querySelector('video')).not.toBeNull();
    expect(after.querySelector('h1')?.hasAttribute('id')).toBe(false);
  });

  test('an enclosing LocalLinkContext still applies when resolveLocalLink is absent', async () => {
    const el = await render(
      <LocalLinkContext.Provider value={() => ({ kind: 'unavailable', title: 'From the outer host' })}>
        <RenderedMarkdown markdown={DOC} />
      </LocalLinkContext.Provider>,
    );
    const inert = Array.from(el.querySelectorAll('[data-local-link="unavailable"]')).find((n) => n.textContent === 'local doc');
    expect(inert?.getAttribute('title')).toBe('From the outer host');
  });

  test('an unavailable link\'s `after` (deprecated) is still drawn right after the inert link, with its tooltip', async () => {
    const el = await render(
      <LocalLinkContext.Provider value={() => ({ kind: 'unavailable', title: 'Not here', after: <button data-after-control="">Open</button> })}>
        <RenderedMarkdown markdown={DOC} />
      </LocalLinkContext.Provider>,
    );
    const inert = Array.from(el.querySelectorAll('[data-local-link="unavailable"]')).find((n) => n.textContent === 'local doc')!;
    expect(inert.getAttribute('title')).toBe('Not here');
    expect(inert.nextElementSibling?.hasAttribute('data-after-control')).toBe(true);
  });

  test('`wrap` draws the inert link\'s text through the host, with no default tooltip', async () => {
    const el = await render(
      <LocalLinkContext.Provider value={() => ({ kind: 'unavailable', title: 'Not here', wrap: (text) => <span data-host-wrap="">{text}</span> })}>
        <RenderedMarkdown markdown={DOC} />
      </LocalLinkContext.Provider>,
    );
    const inert = Array.from(el.querySelectorAll('[data-local-link="unavailable"]')).find((n) => n.textContent === 'local doc')!;
    expect(inert.parentElement?.hasAttribute('data-host-wrap')).toBe(true);
    expect(inert.hasAttribute('title')).toBe(false);
  });

  // A README-style themed image (#2328): with a resolver, `responsiveImages`
  // keeps the dark-mode `<source>`, its candidate resolved like the `<img>`.
  // Without it the resolver host gets today's behavior (sources dropped), and
  // a candidate the resolver refuses never reaches the browser.
  test('responsiveImages keeps <picture> sources with each srcset candidate resolved', async () => {
    const themed = [
      '<picture>',
      '<source media="(prefers-color-scheme: dark)" srcset="https://cdn.test/dark.png 1x, https://cdn.test/dark@2x.png 2x">',
      '<img src="https://cdn.test/light.png" srcset="https://cdn.test/light@2x.png 2x" alt="themed">',
      '</picture>',
    ].join('');
    const resolveImage = (src: string) => ({ kind: 'src' as const, src: `/proxy?u=${encodeURIComponent(src)}` });

    const kept = await render(<RenderedMarkdown markdown={themed} resolveImage={resolveImage} responsiveImages />);
    const source = kept.querySelector('picture source');
    expect(source?.getAttribute('media')).toBe('(prefers-color-scheme: dark)');
    expect(source?.getAttribute('srcset')).toBe(
      `/proxy?u=${encodeURIComponent('https://cdn.test/dark.png')} 1x, /proxy?u=${encodeURIComponent('https://cdn.test/dark@2x.png')} 2x`,
    );
    expect(kept.querySelector('img')?.getAttribute('srcset')).toBe(`/proxy?u=${encodeURIComponent('https://cdn.test/light@2x.png')} 2x`);

    const dropped = await render(<RenderedMarkdown markdown={themed} resolveImage={resolveImage} />);
    expect(dropped.querySelector('picture source')).toBeNull();
    expect(dropped.querySelector('img')?.hasAttribute('srcset')).toBe(false);

    const refuseDark = (src: string) => (src.includes('dark') ? { kind: 'unavailable' as const, title: 'no' } : null);
    const refused = await render(<RenderedMarkdown markdown={themed} resolveImage={refuseDark} responsiveImages />);
    expect(refused.querySelector('picture source')).toBeNull();
    expect(refused.innerHTML).not.toContain('dark');
  });

  // A host that serves a smaller copy of a big picture (the Inbox's `?w=`) names the original's width: the picture
  // lays out as the original would, and decodes off the main thread only when it nears the view.
  test("a resolved image with the original's width draws at that width, lazily and decoded async", async () => {
    const doc = ['![shot](img/a.png)', '', '<p><img src="img/b.png" alt="raw"> <img src="img/c.png" width="300" alt="sized"></p>'].join('\n');
    const resolveImage = (src: string) => ({ kind: 'src' as const, src: `/copy/${src}?w=1600`, width: 3840 });
    const host = await render(<RenderedMarkdown markdown={doc} resolveImage={resolveImage} />);
    const shot = host.querySelector<HTMLImageElement>('img[data-image-src="img/a.png"]')!;
    expect(shot.getAttribute('src')).toBe('/copy/img/a.png?w=1600');
    expect(shot.getAttribute('width')).toBe('3840');
    expect(shot.getAttribute('loading')).toBe('lazy');
    expect(shot.getAttribute('decoding')).toBe('async');
    expect(host.querySelector('img[alt="raw"]')?.getAttribute('width')).toBe('3840');
    // Raw HTML that sized its picture keeps its own size.
    expect(host.querySelector('img[alt="sized"]')?.getAttribute('width')).toBe('300');
    // A resolution without a width leaves the picture at its own size, as before.
    const plain = await render(<RenderedMarkdown markdown="![shot](img/a.png)" resolveImage={(src) => ({ kind: 'src', src: `/copy/${src}` })} />);
    expect(plain.querySelector('img')?.hasAttribute('width')).toBe(false);
    // ...and decodes as the browser chooses, as before: async decoding is part of the smaller copy's opt-in only.
    expect(plain.querySelector('img')?.hasAttribute('decoding')).toBe(false);
    const none = await render(<RenderedMarkdown markdown="![shot](img/a.png)" />);
    expect(none.querySelector('img')?.hasAttribute('decoding')).toBe(false);
  });

  // A host that will never show a picture (the Inbox, for a path a cloud agent named): its words in its place, as
  // plain text, and no element that could load it.
  test('an unavailable picture with `plain` is its alt text only: no img, no placeholder, nothing for no alt', async () => {
    const doc = ['Before ![the chart](img/a.png) after ![](img/blank.png) end.', '', '<p><img src="img/b.png" alt="the table"> <img src="img/c.png"></p>', '', 'Inline <img src="img/d.png" alt="the map"> here.'].join('\n');
    const resolveImage = () => ({ kind: 'unavailable' as const, title: '', plain: true as const });
    const host = await render(
      <InlineImageTagsContext.Provider value>
        <RenderedMarkdown markdown={doc} resolveImage={resolveImage} />
      </InlineImageTagsContext.Provider>,
    );
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('[data-image-unavailable]')).toBeNull();
    const text = host.textContent!.replace(/\s+/g, ' ');
    expect(text).toContain('Before the chart after end.');
    expect(text).toContain('the table');
    expect(text).toContain('Inline the map here.');
    expect(text).not.toContain('Image');
    // Without `plain`, the same pictures are placeholders, as before.
    const held = await render(<RenderedMarkdown markdown={doc} resolveImage={() => ({ kind: 'unavailable', title: 'no' })} />);
    expect(held.querySelectorAll('[data-image-unavailable]').length).toBeGreaterThan(0);
  });

  // A `data:` candidate's comma is part of its URL. Split there, the tail
  // (`AAAA`) became a relative candidate and an `/api/image?path=AAAA` fetch.
  test('responsiveImages keeps a data: srcset candidate whole', async () => {
    const inline = 'data:image/png;base64,AAAA';
    const html = `<p><img src="https://cdn.test/light.png" srcset="${inline} 2x, https://cdn.test/light@3x.png 3x" alt="inline"></p>`;
    const asked: string[] = [];
    const resolveImage = (src: string) => {
      asked.push(src);
      return src.startsWith('https:') ? { kind: 'src' as const, src: `/proxy?u=${encodeURIComponent(src)}` } : null;
    };
    const el = await render(<RenderedMarkdown markdown={html} resolveImage={resolveImage} responsiveImages />);
    expect(el.querySelector('img')?.getAttribute('srcset')).toBe(
      `${inline} 2x, /proxy?u=${encodeURIComponent('https://cdn.test/light@3x.png')} 3x`,
    );
    expect(asked).not.toContain('AAAA');
    expect(el.innerHTML).not.toContain('/api/image');
  });

  test('headingAnchors gives headings deduplicated slug ids', async () => {
    const el = await render(<RenderedMarkdown markdown={DOC} headingAnchors />);
    expect(Array.from(el.querySelectorAll('h1, h2')).map((h) => h.id)).toEqual(['title', 'title-1']);
  });
});
