/**
 * Bridge connecting an open Inbox thread inside ThreadPane to TopicTreeView.
 * Derives the live TopicTreeModel from the thread's messages, attachments,
 * inline images, and repo links without making any extra network requests
 * (so it works identically on local and linked-machine threads).
 */

import { forwardRef, useEffect, useMemo, type RefObject } from 'react';
import type { InboxAttachmentState, InboxProjectRepo, InboxThread } from '@plannotator/core/inbox-types';
import { readableVersion } from '../attachments';
import { Tip } from '../components/Tip';
import { useInboxFileSource } from '../fileSource';
import { TopicIcon } from './icons';
import { buildTopicTreeFromThread, type TopicViewMode } from './model';
import { TopicTreeView } from './TopicTreeView';

export const TopicTreeHeaderButton = forwardRef<HTMLButtonElement, { open: boolean; onToggle: () => void }>(
  function TopicTreeHeaderButton({ open, onToggle }, ref) {
    return (
      <Tip content={open ? 'Back to the thread' : 'Topic tree: branches, reply graph, growth canopy and timeline'}>
        <button
          ref={ref}
          type="button"
          className="ib-iconbtn ib-artbtn"
          aria-label="Topic tree"
          aria-pressed={open}
          onClick={onToggle}
          data-topic-tree-button=""
        >
          <TopicIcon name="tree" small />
        </button>
      </Tip>
    );
  },
);

export interface ThreadTopicTreeSlotProps {
  thread: InboxThread;
  attachments: readonly InboxAttachmentState[];
  inlineImages: readonly InboxAttachmentState[];
  repoOf?: (messageId: string) => InboxProjectRepo | null | undefined;
  fallbackHost?: string;
  view: TopicViewMode;
  onViewChange: (view: TopicViewMode) => void;
  onBackToThread: () => void;
  onOpenMessageInThread: (messageId: string) => void;
  /** Opens the thread's native Artifacts view, where a file is opened and read. */
  onOpenArtifacts: () => void;
  /** The header's Topic Tree button: Escape (or any close that unmounts the tree) returns focus here. */
  exitFocusRef?: RefObject<HTMLButtonElement | null>;
}

export const ThreadTopicTreeSlot = forwardRef<HTMLHeadingElement, ThreadTopicTreeSlotProps>(function ThreadTopicTreeSlot(
  {
    thread,
    attachments,
    inlineImages,
    repoOf,
    fallbackHost,
    view,
    onViewChange,
    onBackToThread,
    onOpenMessageInThread,
    onOpenArtifacts,
    exitFocusRef,
  },
  headingRef,
) {
  const fileSource = useInboxFileSource();
  useEffect(() => {
    if (headingRef && typeof headingRef !== 'function') {
      headingRef.current?.focus({ preventScroll: true });
    }
    return () => exitFocusRef?.current?.focus({ preventScroll: true });
  }, [headingRef, exitFocusRef]);

  const model = useMemo(
    () =>
      buildTopicTreeFromThread({
        thread,
        attachments,
        inlineImages,
        repoOf,
        fallbackHost,
        imageUrlOf: (att) => fileSource.imageUrl(att, readableVersion(att)),
      }),
    [thread, attachments, inlineImages, repoOf, fallbackHost, fileSource],
  );

  return (
    <TopicTreeView
      ref={headingRef}
      model={model}
      view={view}
      onViewChange={onViewChange}
      onBackToThread={onBackToThread}
      onOpenMessageInThread={onOpenMessageInThread}
      onOpenNativeArtifacts={onOpenArtifacts}
    />
  );
});
