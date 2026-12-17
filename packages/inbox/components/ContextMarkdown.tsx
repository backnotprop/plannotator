/**
 * An agent's context (a question's, an action item's why) drawn as markdown,
 * read only, with the message's images: lists, bold, code and links as the
 * thread's question cards draw them. One path for decision mode's card and
 * the action item checklist.
 */
import { useMemo } from 'react';
import { inboxInlineMediaKind } from '@plannotator/core/inbox-inline-media';
import { ImageResolverContext, useImageResolver, type ImageResolver } from '@plannotator/ui/components/ImageResolverContext';
import { getImageSrc } from '@plannotator/ui/components/ImageThumbnail';
import type { HtmlEmbedHost } from '@plannotator/ui/components/html-embed/HtmlEmbedBlock';
import type { LocalLinkResolver } from '@plannotator/ui/components/LocalLinkContext';
import { Viewer } from '@plannotator/ui/components/Viewer';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { CLOUD_MEDIA_NOT_SENT, cloudMediaNotSent, isCloudMediaSender, inboxMessageImageBase, type CloudMediaSender } from '../images';

const noop = () => {};
const NO_ANNOTATIONS: never[] = [];

export function ContextMarkdown({
  markdown,
  messageId,
  sender,
  onImage = noop,
  className,
  refRepo = null,
  refUserLink,
  resolveLocalLink,
  htmlEmbeds,
  ...data
}: {
  markdown: string;
  /** The message whose images the markdown may show. None: the host's `ImageResolverContext` decides. */
  messageId?: string;
  /** Who wrote the markdown and what media it sent (`cloudMediaNotSent`): a cloud agent's media by a path it did not send asks for nothing. */
  sender?: CloudMediaSender;
  onImage?: (src: string, alt: string) => void;
  /** The thread's repo, so `#123` and `owner/repo#123` link as in the message (none: `#123` stays plain, `owner/repo#123` links on github.com). */
  refRepo?: { display: string; host?: string } | null;
  /** Where a bare `@name` links, by who wrote the markdown (`useMentionLink`). None: the repo's user page. */
  refUserLink?: ((handle: string) => string | null) | null;
  /** What a path in the markdown is. None: the renderer's default, which is an address of this window. */
  resolveLocalLink?: LocalLinkResolver;
  /** ```html and ```svg fences drawn (a question's context); none: they stay code. */
  htmlEmbeds?: HtmlEmbedHost;
  /** The wrapper's classes: `ib-body` plus the place's own. */
  className: string;
} & { [attr: `data-${string}`]: string }) {
  const blocks = useMemo(() => parseMarkdownToBlocks(markdown, { frontmatter: false }), [markdown]);
  const base = messageId ? inboxMessageImageBase(messageId) : undefined;
  const parent = useImageResolver();
  const sentKey = sender ? `${isCloudMediaSender(sender)}:${sender.picturesOnly === true}\n${(sender.inline_images ?? []).map((image) => image.ref).join('\n')}` : '';
  const resolveMedia = useMemo<ImageResolver>(() => (src) => {
    // Media a cloud agent named by a path it did not send: no request, its alt text only (the parent's answer too).
    if (sender && cloudMediaNotSent(sender, src)) return CLOUD_MEDIA_NOT_SENT;
    const up = parent?.(src) ?? null;
    if (up?.kind === 'unavailable') return up;
    const media = base && !/^(https?:|data:|blob:)/i.test(src) ? inboxInlineMediaKind(src) : null;
    return media ? { kind: 'src', src: getImageSrc(src, base), media } : up;
  }, [base, parent, sentKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!markdown) return null;
  const body = (
    <div className={className} {...data}>
      <Viewer
        blocks={blocks}
        markdown={markdown}
        annotations={NO_ANNOTATIONS}
        onAddAnnotation={noop}
        onSelectAnnotation={noop}
        selectedAnnotationId={null}
        mode="selection"
        taterMode={false}
        maxWidth={null}
        stickyActions={false}
        disableCodePathValidation
        refRepo={refRepo}
        refUserLink={refUserLink}
        resolveLocalLink={resolveLocalLink}
        htmlEmbeds={htmlEmbeds}
        imageBaseDir={base}
        onImageClick={onImage}
        questionDecisionLines={false}
        answerOnly
        readOnly
      />
    </div>
  );
  return base || sender ? <ImageResolverContext.Provider value={resolveMedia}>{body}</ImageResolverContext.Provider> : body;
}
