import React, { useMemo } from 'react';
import type { Block } from '../types';
import { parseMarkdownToBlocks, groupBlocks, computeListIndices } from '../utils/parser';
import { setMarkdownSource } from '../utils/selectionMarkdown';
import { BlockRenderer } from './BlockRenderer';
import { LocalLinkContext, type LocalLinkResolver } from './LocalLinkContext';
import { ImageResolverContext, PreserveResolvedVideosContext, ResolvedResponsiveImagesContext, type ImageResolver } from './ImageResolverContext';
import { SoftLineBreaksContext } from './InlineMarkdown';
import { buildHeadingSlugMap } from '../utils/slugify';
import { FootnoteList, FootnoteProvider, useFootnotes } from './footnotes/Footnotes';

/**
 * Full markdown renderer for surfaces outside the plan editor (e.g. the PR
 * description). Reuses the shared {@link BlockRenderer} — so tables, HTML,
 * callouts, code, and `data-block-id` all come along — without dragging in the
 * plan Viewer's diagram/toolbar/lightbox machinery.
 *
 * Sizing/spacing is inherited from the wrapper: pass `className="md-compact"`
 * (or any scope) to override the renderer's plan-sized defaults via CSS.
 */
export interface RenderedMarkdownProps {
  markdown: string;
  className?: string;
  onImageClick?: (src: string, alt: string) => void;
  onOpenLinkedDoc?: (path: string) => void;
  onOpenCodeFile?: (path: string) => void;
  githubRepo?: string;
  repoHost?: string;
  /**
   * Optional: decides what a link to a local path does (open it in the host,
   * or render it inert). Same contract as Viewer's `resolveLocalLink`.
   * Absent, links render exactly as before.
   */
  resolveLocalLink?: LocalLinkResolver;
  /**
   * Optional: decides where an image loads from, or that it is not shown.
   * Absent, images resolve exactly as before.
   */
  resolveImage?: ImageResolver;
  /** Preserve raw HTML videos when the image resolver is only a URL rewriter. */
  preserveVideos?: boolean;
  /** With `resolveImage`: keep raw HTML's `<picture><source>` and `srcset`, each candidate resolved (see ResolvedResponsiveImagesContext). */
  responsiveImages?: boolean;
  /** Optional host rendering for paragraphs; the fallback keeps the standard renderer. */
  renderParagraph?: (block: Block, fallback: React.ReactNode) => React.ReactNode;
  /**
   * Optional: give headings slug ids (Viewer's slugger, GitHub dedup), so a
   * host can scroll to `#section` links. Absent/false, headings carry no id.
   */
  headingAnchors?: boolean;
  /**
   * Optional: draw every bare newline in inline text as a line break, as
   * GitHub does for issue, PR and comment text. Absent/false, a bare newline
   * stays a space. Code blocks and paragraph spacing are not affected.
   */
  softLineBreaks?: boolean;
}

export const RenderedMarkdown: React.FC<RenderedMarkdownProps> = ({
  markdown,
  className,
  onImageClick,
  onOpenLinkedDoc,
  onOpenCodeFile,
  githubRepo,
  repoHost,
  resolveLocalLink,
  resolveImage,
  preserveVideos = false,
  responsiveImages = false,
  renderParagraph,
  headingAnchors = false,
  softLineBreaks = false,
}) => {
  const blocks = useMemo(() => parseMarkdownToBlocks(markdown), [markdown]);
  const footnotes = useFootnotes(blocks);
  const groups = useMemo(() => groupBlocks(footnotes ? footnotes.bodyBlocks : blocks), [blocks, footnotes]);
  const headingSlugMap = useMemo(
    () => (headingAnchors ? buildHeadingSlugMap(blocks) : null),
    [blocks, headingAnchors],
  );
  const cb = { onImageClick, onOpenLinkedDoc, onOpenCodeFile, githubRepo, repoHost };
  const renderBlock = (block: Block) => {
    const fallback = <BlockRenderer block={block} headingAnchorId={headingSlugMap?.get(block.id)} {...cb} />;
    return block.type === 'paragraph' && renderParagraph ? renderParagraph(block, fallback) : fallback;
  };

  let body = (
    <div className={className} ref={(el) => setMarkdownSource(el, markdown)}>
      {groups.map((group) =>
        group.type === 'list-group' ? (
          (() => {
            const indices = computeListIndices(group.blocks);
            return (
              <div key={group.key}>
                {group.blocks.map((block, i) => (
                  <BlockRenderer key={block.id} block={block} orderedIndex={indices[i]} headingAnchorId={headingSlugMap?.get(block.id)} {...cb} />
                ))}
              </div>
            );
          })()
        ) : (
          <React.Fragment key={group.block.id}>{renderBlock(group.block)}</React.Fragment>
        ),
      )}
      {footnotes && <FootnoteList index={footnotes} {...cb} />}
    </div>
  );
  body = <FootnoteProvider index={footnotes}>{body}</FootnoteProvider>;
  // Provide only what the caller passed, so an enclosing provider still
  // applies when a prop is absent.
  if (softLineBreaks) {
    body = <SoftLineBreaksContext.Provider value={true}>{body}</SoftLineBreaksContext.Provider>;
  }
  if (preserveVideos) {
    body = <PreserveResolvedVideosContext.Provider value={true}>{body}</PreserveResolvedVideosContext.Provider>;
  }
  if (responsiveImages) {
    body = <ResolvedResponsiveImagesContext.Provider value={true}>{body}</ResolvedResponsiveImagesContext.Provider>;
  }
  if (resolveImage) {
    body = <ImageResolverContext.Provider value={resolveImage}>{body}</ImageResolverContext.Provider>;
  }
  if (resolveLocalLink) {
    body = <LocalLinkContext.Provider value={resolveLocalLink}>{body}</LocalLinkContext.Provider>;
  }
  return body;
};
