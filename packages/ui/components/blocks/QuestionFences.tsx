/**
 * A question card's context draws its fences as the document around it does: ```mermaid, ```dot and
 * ```plannotator-diagram as diagrams, ```html and ```svg as a page and a picture where the host serves embeds
 * (`htmlEmbeds`). `Viewer` provides this itself; a host that renders `QuestionBlock` on its own wraps it in
 * `QuestionFences`.
 *
 * Read only: comments belong to the card, so a drawing here takes none.
 */
import React, { lazy, Suspense, useCallback, useContext, useMemo, useRef } from 'react';
import type { Annotation, Block } from '../../types';
import { isGraphvizLanguage, isMermaidLanguage, isNativeDiagramLanguage } from '../diagramLanguages';
import { isHtmlEmbedLanguage, isSvgFenceLanguage } from '../html-embed/languages';
import type { HtmlEmbedHost } from '../html-embed/HtmlEmbedBlock';
import { DiagramBlockPending } from '../diagram/DiagramPending';
import { NativeDiagramBlockContext, type NativeDiagramRenderer } from '../diagram/nativeDiagramEnabled';
import { LazyBlockBoundary } from '../LazyBlockBoundary';
import { CodeBlock } from './CodeBlock';
import { QuestionFenceContext, type QuestionFenceRenderer } from './questionFenceContext';

const MermaidBlock = lazy(async () => ({ default: (await import('../MermaidBlock')).MermaidBlock }));
const GraphvizBlock = lazy(async () => ({ default: (await import('../GraphvizBlock')).GraphvizBlock }));
const HtmlEmbedBlock = lazy(async () => ({ default: (await import('../html-embed/HtmlEmbedBlock')).HtmlEmbedBlock }));
const SvgFenceBlock = lazy(async () => ({ default: (await import('../html-embed/SvgFenceBlock')).SvgFenceBlock }));

const NO_ANNOTATIONS: Annotation[] = [];
const noop = () => {};

type NativeProps = React.ComponentProps<NativeDiagramRenderer>;

export interface QuestionFencesProps {
  htmlEmbeds?: HtmlEmbedHost;
  nativeDiagramPoster?: boolean;
  nativeDiagramCompactCard?: boolean;
  onOpenDiagramFile?: NativeProps['onOpenFile'];
  renderExpandedDiagramFile?: NativeProps['renderExpandedFile'];
  children: React.ReactNode;
}

export function QuestionFences({ htmlEmbeds, nativeDiagramPoster, nativeDiagramCompactCard, onOpenDiagramFile, renderExpandedDiagramFile, children }: QuestionFencesProps) {
  const NativeDiagramBlock = useContext(NativeDiagramBlockContext);
  // Only the page and who wrote it: element comments and page actions name a block of the document, and a fence inside
  // a card is not one.
  const hostRef = useRef(htmlEmbeds);
  hostRef.current = htmlEmbeds;
  const serves = !!htmlEmbeds;
  const author = htmlEmbeds?.author;
  const embeds = useMemo<HtmlEmbedHost | null>(
    () => (serves ? { frameUrl: (html) => hostRef.current!.frameUrl(html), author } : null),
    [serves, author],
  );
  const fileRefs = useRef({ onOpenDiagramFile, renderExpandedDiagramFile });
  fileRefs.current = { onOpenDiagramFile, renderExpandedDiagramFile };
  const opensFiles = !!onOpenDiagramFile;
  const expandsFiles = !!renderExpandedDiagramFile;

  const render = useCallback<QuestionFenceRenderer>((block: Block, id: string) => {
    if (block.type !== 'code') return null;
    const source = <CodeBlock block={block} isHovered={false} />;
    if (embeds && (isHtmlEmbedLanguage(block.language) || isSvgFenceLanguage(block.language))) {
      return (
        <LazyBlockBoundary fallback={(notice) => <>{notice}{source}</>}>
          <Suspense fallback={source}>
            {isHtmlEmbedLanguage(block.language) ? <HtmlEmbedBlock block={block} host={embeds} /> : <SvgFenceBlock block={block} />}
          </Suspense>
        </LazyBlockBoundary>
      );
    }
    const drawing = { ...block, id };
    if (NativeDiagramBlock && isNativeDiagramLanguage(block.language)) {
      return (
        <LazyBlockBoundary fallback={(notice) => <>{notice}{source}</>}>
          <Suspense fallback={source}>
            <NativeDiagramBlock block={drawing} annotations={NO_ANNOTATIONS} onSelectAnnotation={noop} selectedAnnotationId={null}
              poster={nativeDiagramPoster} compactCard={nativeDiagramCompactCard}
              onOpenFile={opensFiles ? (ref) => fileRefs.current.onOpenDiagramFile?.(ref) : undefined}
              renderExpandedFile={expandsFiles ? (...args) => fileRefs.current.renderExpandedDiagramFile!(...args) : undefined} />
          </Suspense>
        </LazyBlockBoundary>
      );
    }
    const kind = isMermaidLanguage(block.language) ? 'mermaid' : isGraphvizLanguage(block.language) ? 'graphviz' : null;
    if (!kind) return null;
    const Diagram = kind === 'mermaid' ? MermaidBlock : GraphvizBlock;
    return (
      <LazyBlockBoundary fallback={(notice) => <DiagramBlockPending block={drawing} kind={kind} notice={notice} />}>
        <Suspense fallback={<DiagramBlockPending block={drawing} kind={kind} />}>
          <Diagram block={drawing} annotations={NO_ANNOTATIONS} onSelectAnnotation={noop} selectedAnnotationId={null} readOnly />
        </Suspense>
      </LazyBlockBoundary>
    );
  }, [embeds, NativeDiagramBlock, nativeDiagramPoster, nativeDiagramCompactCard, opensFiles, expandsFiles]);

  return <QuestionFenceContext.Provider value={render}>{children}</QuestionFenceContext.Provider>;
}
