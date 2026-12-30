/**
 * The sent reply's parts after the words (the rest, the feedback): read-only text, drawn by MessageBody with the
 * same pictures, links and live blocks as the message's own words.
 */
import type { ComponentProps } from 'react';
import { Viewer } from '@plannotator/ui/components/Viewer';
import type { Block } from '@plannotator/ui/types';
import { NO_ANNOTATIONS, noop } from '../../thread/helpers';

/** What the read-only parts share with the message's words. */
export type SentPartLinks = Pick<
  ComponentProps<typeof Viewer>,
  'imageBaseDir' | 'onImageClick' | 'resolveLocalLink' | 'refRepo' | 'refUserLink' | 'htmlEmbeds'
>;

export function sentPartViewer(links: SentPartLinks, parts: Block[], markdown: string) {
  return (
    <Viewer
      blocks={parts}
      markdown={markdown}
      annotations={NO_ANNOTATIONS}
      onAddAnnotation={noop}
      onSelectAnnotation={noop}
      selectedAnnotationId={null}
      allowImages={false}
      mode="selection"
      clickAWord={false}
      taterMode={false}
      maxWidth={null}
      stickyActions={false}
      disableCodePathValidation
      imageBaseDir={links.imageBaseDir}
      onImageClick={links.onImageClick}
      resolveLocalLink={links.resolveLocalLink}
      refRepo={links.refRepo}
      refUserLink={links.refUserLink}
      answerOnly
      htmlEmbeds={links.htmlEmbeds}
      readOnly
      questionDecisionLines={false}
    />
  );
}
