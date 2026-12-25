import React, { useState, useRef, useEffect, useCallback, useContext } from 'react';
import type { Block } from '../../types';
import { CodeBlockFrameContext } from './CodeBlockFrame';
import { copyTextToClipboard } from '../../utils/clipboard';
import { applyHighlight, codeBlockClassName, codeBlockKeepsLayout } from '../../utils/codeHighlight';
import { useFenceTheme } from '../../hooks/useFenceTheme';
import { useConfigValue } from '../../config/useConfig';
import { sourceLineAttrs } from '../../utils/sourceLineAttrs';

interface CodeBlockProps {
  block: Block;
  onHover?: (element: HTMLElement) => void;
  onLeave?: () => void;
  isHovered: boolean;
}

export const CodeBlock: React.FC<CodeBlockProps> = ({ block, onHover, onLeave }) => {
  const [copied, setCopied] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLElement>(null);
  const fenceTheme = useFenceTheme();
  const codeOverflow = useConfigValue('codeOverflow');

  // Highlight on mount, on content/language change, and whenever the palette
  // changes. Language-less fences stay plain text (#1212) — nothing is guessed.
  useEffect(() => {
    if (codeRef.current) {
      codeRef.current.className = codeBlockClassName(block.language);
      applyHighlight(codeRef.current, block.content, block.language, fenceTheme);
    }
  }, [block.content, block.language, fenceTheme]);

  const handleCopy = useCallback(async () => {
    if (await copyTextToClipboard(block.content)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      console.error('Failed to copy');
    }
  }, [block.content]);

  const handleMouseEnter = () => {
    if (containerRef.current && onHover) {
      onHover(containerRef.current);
    }
  };

  // Build className for code element
  const codeClassName = codeBlockClassName(block.language);
  // A host's tools beside Copy (CodeBlockFrame.ts); none: the block as it always was.
  const Frame = useContext(CodeBlockFrameContext);

  const copyButton = (alone: boolean) => (
      <button
        onClick={handleCopy}
        className={`${alone ? 'absolute top-2 right-2 z-10 ' : ''}p-1.5 rounded-md bg-muted/80 hover:bg-muted text-muted-foreground hover:text-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity`}
        title={copied ? 'Copied!' : 'Copy code'}
        data-code-copy=""
      >
        {copied ? (
          <svg className="w-4 h-4 text-success" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        ) : (
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
        )}
      </button>
  );

  const draw = (tools: React.ReactNode) => (
    <div
      ref={containerRef}
      className="relative group my-5"
      data-block-id={block.id}
      // A whole-file code document: its text is the source, so the
      // highlighter measures a selection's real offset in it.
      data-content-start-line={typeof block.contentStartLine === 'number' ? block.contentStartLine : undefined}
      onMouseEnter={onHover ? handleMouseEnter : undefined}
      onMouseLeave={onLeave}
      {...sourceLineAttrs(block)}
    >
      {tools ? (
        <div className="absolute top-2 right-2 z-10 flex items-center gap-1" data-code-tools="">
          {tools}
          {copyButton(false)}
        </div>
      ) : (
        copyButton(true)
      )}
      {/* Code reads left to right whatever the text around it. */}
      <pre dir="ltr" className="rounded-lg text-[13px] overflow-x-auto bg-muted/50 border border-border/30">
        <code
          ref={codeRef}
          className={codeClassName}
          data-keep-layout={codeOverflow !== 'wrap' && codeBlockKeepsLayout(block.content) ? '' : undefined}
        >{block.content}</code>
      </pre>
    </div>
  );
  return Frame ? <Frame block={block} renderBlock={draw} /> : draw(null);
};
