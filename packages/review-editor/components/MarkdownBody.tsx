/**
 * Lightweight block-level markdown renderer for GitHub-sourced text
 * (PR descriptions, PR comments, commit messages). No annotation
 * infrastructure — the full document surface is Viewer/BlockRenderer.
 */
import React, { useMemo, useRef, useLayoutEffect } from 'react';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import type { Block } from '@plannotator/ui/types';
import { MAX_QUOTE_DEPTH, isProseQuote, parseQuoteBody } from '@plannotator/ui/components/blocks/BlockquoteBlock';
import { parseTableContent } from '@plannotator/ui/components/blocks/TableBlock';
import { sanitizeInlineHtml } from '@plannotator/ui/utils/sanitizeHtml';
import { paintAuthorColors } from '@plannotator/ui/utils/authorColorContrast';
import { withoutHtmlComments } from '@plannotator/ui/utils/htmlComments';
import { renderInlineMarkdown as renderInline } from '../utils/renderInlineMarkdown';
import type { PRMetadata } from '@plannotator/shared/pr-types';
import { forgejoImageHandling, prImageSrc, prImageSrcset } from '../utils/prImage';

/** How an image's address is rewritten to load with the reviewer's credentials; none: as written. */
type ImageSrc = ((src: string) => string) | undefined;
import { PRMediaScope, PR_MEDIA_SKIP_ATTR } from './PRMediaScope';
import { OpenInArtifactsButton } from './OpenInArtifactsButton';

function renderInlineMarkdown(content: string, imageSrc: ImageSrc) {
  return renderInline(content, { resolveImageSrc: imageSrc });
}

/**
 * Comment HTML with GitHub attachment image URLs (`src`, and every `srcset`
 * candidate, so a `<picture>`'s dark-mode `<source>` still applies) routed
 * through the proxy. The rewrite runs on an inert `<template>` first and the
 * sanitizer last, so what is inserted is exactly DOMPurify's output.
 */
function sanitizePRHtml(content: string, imageSrc: ImageSrc): string {
  if (!imageSrc) return sanitizeInlineHtml(content);
  const template = document.createElement('template');
  template.innerHTML = content;
  for (const image of template.content.querySelectorAll('img')) {
    const src = image.getAttribute('src');
    if (src) image.setAttribute('src', imageSrc(src));
  }
  for (const element of template.content.querySelectorAll('img[srcset], picture source[srcset]')) {
    element.setAttribute('srcset', prImageSrcset(element.getAttribute('srcset') ?? '', imageSrc));
  }
  return sanitizeInlineHtml(template.innerHTML);
}



/** Check if content contains HTML tags that should be rendered natively. */
const HTML_TAG_RE = /<[a-z][a-z0-9]*[\s/>]/i;
const containsHtml = (text: string) => HTML_TAG_RE.test(text);

/** Renders sanitized HTML and hides broken images via ref (no inline event handlers). */
function SafeHtml({ html, as: Tag = 'div' }: { html: string; as?: 'div' | 'span' }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const imgs = ref.current.querySelectorAll('img');
    imgs.forEach((img) => {
      img.onerror = () => { img.style.display = 'none'; img.onerror = null; };
    });
    // An author's colour from GitHub text is held to the theme like a document's.
    return paintAuthorColors(ref.current);
  }, [html]);
  return <Tag ref={ref as any} dangerouslySetInnerHTML={{ __html: html }} />;
}

/**
 * Render inline content — if it contains HTML tags, sanitize and render.
 * Otherwise use our markdown renderer.
 */
function renderContent(content: string, imageSrc: ImageSrc): React.ReactNode {
  if (containsHtml(content)) {
    return <SafeHtml html={sanitizePRHtml(content, imageSrc)} as="span" />;
  }
  return renderInlineMarkdown(content, imageSrc);
}

/** Video file links (GitHub can't inline-play these either, but we can). */
const VIDEO_EXT_RE = /\.(webm|mp4|mov|m4v|ogg)(\?[^\s)]*)?$/i;

/** A paragraph that is exactly one markdown link (or bare URL) to a video file. */
function parseLoneVideoLink(content: string): { url: string; label: string } | null {
  const t = content.trim();
  const md = t.match(/^\[([^\]]*)\]\(([^)\s]+)\)$/);
  if (md && VIDEO_EXT_RE.test(md[2])) return { url: md[2], label: md[1] || md[2] };
  if (/^https?:\/\/\S+$/.test(t) && VIDEO_EXT_RE.test(t)) return { url: t, label: t };
  return null;
}

/** The block without its HTML comments; none when it held nothing else. */
function withoutCommentsIn(block: Block): Block[] {
  if (block.type === 'code' || !block.content.includes('<!--')) return [block];
  const content = withoutHtmlComments(block.content);
  return content.trim() ? [{ ...block, content }] : [];
}

/** Render a simplified block-level markdown view (no annotation infrastructure). */
export function MarkdownBody({ markdown, textClassName = 'text-xs', authenticatedImages = false, prMedia = false, forgejoPR = null, hideComments = false }: {
  markdown: string;
  textClassName?: string;
  authenticatedImages?: boolean;
  prMedia?: boolean;
  /** A Forgejo PR: its own uploads in this text load through the proxy. */
  forgejoPR?: PRMetadata | null;
  /** The forge's own text: an HTML comment in it (a bot's marker, a template's notes) is not drawn, as on the forge. */
  hideComments?: boolean;
}) {
  const forgejo = useMemo(() => forgejoImageHandling(forgejoPR), [forgejoPR]);
  const blocks = useMemo(() => {
    const parsed = parseMarkdownToBlocks(forgejo ? forgejo.prepare(markdown) : markdown);
    return hideComments ? parsed.flatMap(withoutCommentsIn) : parsed;
  }, [markdown, forgejo, hideComments]);
  const imageSrc: ImageSrc = forgejo ? forgejo.src : authenticatedImages ? prImageSrc : undefined;

  const body = (
    <div className={`space-y-2.5 ${textClassName} text-foreground/90 leading-relaxed`}>
      {renderBlocks(blocks, imageSrc)}
    </div>
  );
  return prMedia ? <PRMediaScope>{body}</PRMediaScope> : body;
}

/** A quote holding more than paragraphs (a code fence, a list, a nested
 *  quote): its content is the quote's own markdown, rendered as blocks. Past
 *  MAX_QUOTE_DEPTH nested quotes the rest is text (a PR comment can nest
 *  `>` thousands deep, and each level recurses). */
function quoteBlocks(content: string, depth: number): Block[] | null {
  if (depth + 1 >= MAX_QUOTE_DEPTH) return null;
  const inner = parseQuoteBody(content);
  return isProseQuote(inner) ? null : inner;
}

/** `depth`: the number of quotes around these blocks. */
function renderBlocks(blocks: Block[], imageSrc: ImageSrc, depth = 0): React.ReactNode[] {
  return blocks.map((block) => {
    switch (block.type) {
      case 'heading': {
        const Tag = `h${Math.min(block.level ?? 1, 6)}` as keyof JSX.IntrinsicElements;
        const sizes: Record<number, string> = {
          1: 'text-base font-bold',
          2: 'text-sm font-semibold',
          3: 'text-xs font-semibold',
        };
        return (
          <Tag key={block.id} className={`${sizes[block.level ?? 1] ?? 'text-xs font-medium'} text-foreground`}>
            {renderContent(block.content, imageSrc)}
          </Tag>
        );
      }
      case 'code':
        return (
          <pre key={block.id} className="bg-muted/50 rounded-md p-2 text-xs font-mono overflow-x-auto whitespace-pre-wrap">
            <code>{block.content}</code>
          </pre>
        );
      case 'list-item':
        return (
          <div key={block.id} className="flex gap-1.5" style={{ paddingLeft: (block.level ?? 0) * 12 }}>
            <span className="text-muted-foreground shrink-0">{block.checked !== undefined ? (block.checked ? '☑' : '☐') : '•'}</span>
            <span>{renderContent(block.content, imageSrc)}</span>
          </div>
        );
      case 'blockquote': {
        const inner = block.alertKind ? null : quoteBlocks(block.content, depth);
        return (
          <blockquote key={block.id} className="border-l-2 border-border pl-2 text-muted-foreground italic">
            {inner ? <div className="space-y-2.5">{renderBlocks(inner, imageSrc, depth + 1)}</div> : renderContent(block.content, imageSrc)}
          </blockquote>
        );
      }
      case 'hr':
        return <hr key={block.id} className="border-border/50" />;
      case 'table': {
        const { headers, rows } = parseTableContent(block.content);
        if (!headers.length) return null;
        return (
          <div key={block.id} className="overflow-x-auto">
            <table className="min-w-full border-collapse">
              <thead>
                <tr className="border-b border-border">
                  {headers.map((header, i) => (
                    <th key={i} className="px-2 py-1 text-left font-semibold text-foreground/90 bg-muted/30">
                      {renderContent(header, imageSrc)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri} className="border-b border-border/50">
                    {row.map((cell, ci) => (
                      <td key={ci} className="px-2 py-1 align-top">
                        {renderContent(cell, imageSrc)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      default: {
        if (!block.content) return null;
        // A paragraph that is just a link to a video file → inline player
        const video = parseLoneVideoLink(block.content);
        if (video) {
          return (
            <div key={block.id} className="my-1">
              <video
                controls
                preload="metadata"
                src={video.url}
                className="max-w-full rounded-md border border-border bg-black"
              />
              <div className="mt-1 flex min-w-0 items-center gap-2">
                <a
                  href={video.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  {...{ [PR_MEDIA_SKIP_ATTR]: '' }}
                  className="block min-w-0 truncate text-xs text-muted-foreground hover:text-foreground"
                >
                  {video.label}
                </a>
                <OpenInArtifactsButton url={video.url} />
              </div>
            </div>
          );
        }
        // If the entire paragraph is HTML, sanitize and render
        if (containsHtml(block.content)) {
          return <SafeHtml key={block.id} html={sanitizePRHtml(block.content, imageSrc)} />;
        }
        return <p key={block.id}>{renderInlineMarkdown(block.content, imageSrc)}</p>;
      }
    }
  });
}
