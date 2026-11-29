/**
 * Main Inbox Topic Tree workspace component (List, Tree, Growth, sticky Context
 * Rail, and Topic Timeline modal).
 *
 * The thread's files keep their native Artifacts surface: Topic Tree names which
 * message brought which artifact (Growth fruits, Timeline rows) and offers the
 * native Artifacts view to open and read them.
 *
 * Mounts inside ThreadPane when Topic Tree is active (preserving thread messages,
 * scroll, folds, and reply draft underneath) and can also mount standalone with
 * synthetic fixtures for isolated testing and visual verification.
 */

import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TOPIC_STATUS_LABELS,
  topicMessageHash,
  type TopicTreeModel,
  type TopicViewMode,
} from './model';
import { statusIconName, TopicIcon } from './icons';
import { ensureFocusUnobscured, useRovingToolbar } from './navigation';
import { TopicListView } from './TopicListView';
import { TopicReplyTreeView } from './TopicReplyTreeView';
import { TopicGrowthView } from './TopicGrowthView';
import { TopicTimelineDialog } from './TopicDialogs';

export interface TopicTreeViewProps {
  model: TopicTreeModel;
  view?: TopicViewMode;
  onViewChange?: (view: TopicViewMode) => void;
  onBackToThread?: () => void;
  onOpenMessageInThread?: (messageId: string) => void;
  /** Opens the thread's native Artifacts view (files, guides, links, sent versions). */
  onOpenNativeArtifacts?: () => void;
  onExportTimelineMarkdown?: (markdown: string, filename: string) => void;
}

const VIEW_MODES: readonly { id: TopicViewMode; label: string; controls: string }[] = [
  { id: 'list', label: 'List', controls: 'list-view' },
  { id: 'tree', label: 'Tree', controls: 'tree-view' },
  { id: 'growth', label: 'Growth', controls: 'growth-view' },
];

export const TopicTreeView = forwardRef<HTMLHeadingElement, TopicTreeViewProps>(function TopicTreeView(
  {
    model,
    view: controlledView,
    onViewChange,
    onBackToThread,
    onOpenMessageInThread,
    onOpenNativeArtifacts,
    onExportTimelineMarkdown,
  },
  headingRef,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewToolbarRef = useRef<HTMLDivElement>(null);
  const previewTitleRef = useRef<HTMLHeadingElement>(null);

  const [internalView, setInternalView] = useState<TopicViewMode>(controlledView ?? 'list');
  const activeView = controlledView ?? internalView;

  const setView = useCallback(
    (next: TopicViewMode) => {
      if (controlledView === undefined) setInternalView(next);
      onViewChange?.(next);
    },
    [controlledView, onViewChange],
  );

  useRovingToolbar(viewToolbarRef, activeView);

  const [openBranches, setOpenBranches] = useState<Set<string>>(() => {
    const first = model.branches[0]?.id;
    return first ? new Set([first]) : new Set();
  });
  const [selectedId, setSelectedId] = useState<string>(model.defaultSelectedId);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [activeArtifactKey, setActiveArtifactKey] = useState<string | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineHighlightKey, setTimelineHighlightKey] = useState<string | null>(null);

  const artifactByKey = useMemo(() => new Map(model.artifacts.map((a) => [a.key, a])), [model.artifacts]);

  const prevSeedRef = useRef(model.seed);
  // Full reset only when switching to another thread/topic (`model.seed` changes).
  // On same-topic refreshes, preserve filters, open branches, and open dialogs,
  // reconciling only selections that no longer exist in the updated model.
  useEffect(() => {
    if (prevSeedRef.current !== model.seed) {
      prevSeedRef.current = model.seed;
      const first = model.branches[0]?.id;
      setOpenBranches(first ? new Set([first]) : new Set());
      setSelectedId(model.defaultSelectedId);
      setSelectedSourceId(null);
      setActiveArtifactKey(null);
      setTimelineOpen(false);
      setTimelineHighlightKey(null);
      return;
    }

    const validBranchIds = new Set(model.branches.map((b) => b.id));
    setOpenBranches((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validBranchIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
    setSelectedId((prev) => (model.messages.has(prev) ? prev : model.defaultSelectedId));
    setActiveArtifactKey((prev) => (prev && !artifactByKey.has(prev) ? null : prev));
    setTimelineHighlightKey((prev) => (prev && !artifactByKey.has(prev) ? null : prev));
  }, [model, artifactByKey]);

  const selectedChain = useMemo(() => {
    const chain = new Set<string>();
    let cursor: string | null = selectedId;
    const guard = new Set<string>();
    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      chain.add(cursor);
      cursor = model.messages.get(cursor)?.parentId ?? null;
    }
    return chain;
  }, [model.messages, selectedId]);

  const ensureBranchOpenForMessage = useCallback(
    (messageId: string) => {
      const branch = model.branches.find((b) => b.messageIds.includes(messageId));
      if (!branch) return;
      setOpenBranches((prev) => {
        if (prev.has(branch.id)) return prev;
        const next = new Set(prev);
        next.add(branch.id);
        return next;
      });
    },
    [model.branches],
  );

  const selectMessage = useCallback(
    (id: string, sourceId: string | null, moveFocus = true) => {
      if (!model.messages.has(id)) return;
      setSelectedId(id);
      setSelectedSourceId(sourceId);
      ensureBranchOpenForMessage(id);
      if (moveFocus) {
        requestAnimationFrame(() => {
          previewTitleRef.current?.focus({ preventScroll: true });
          previewTitleRef.current?.closest('section')?.scrollIntoView?.({ block: 'nearest' });
        });
      }
    },
    [model.messages, ensureBranchOpenForMessage],
  );

  // A Topic Tree artifact reference names its source message; the native Artifacts
  // surface is where a file is opened, annotated and compared with its sent version.
  const openNativeArtifacts = useCallback(() => {
    setTimelineOpen(false);
    onOpenNativeArtifacts?.();
  }, [onOpenNativeArtifacts]);

  const handleFocusFruit = useCallback(
    (key: string) => {
      const item = artifactByKey.get(key);
      if (!item) return;
      setTimelineOpen(false);
      setActiveArtifactKey(key);
      setView('growth');
      selectMessage(item.sourceId, `growth-${item.sourceId}`, false);
      requestAnimationFrame(() => {
        const btn = containerRef.current?.querySelector<HTMLElement>(`#fruit-${item.number}`);
        btn?.focus({ preventScroll: true });
        btn?.scrollIntoView?.({ block: 'nearest' });
      });
    },
    [artifactByKey, setView, selectMessage],
  );

  const handleFocusTimeline = useCallback((key: string | null) => {
    setTimelineHighlightKey(key);
    setActiveArtifactKey(key);
    setTimelineOpen(true);
  }, []);

  const handleBackToSource = () => {
    const mode = activeView;
    ensureBranchOpenForMessage(selectedId);
    requestAnimationFrame(() => {
      const root = containerRef.current;
      if (!root) return;
      const preferred = selectedSourceId ? root.querySelector<HTMLElement>(`#${CSS.escape(selectedSourceId)}`) : null;
      const fallbackId = mode === 'list' ? `entry-${selectedId}` : mode === 'tree' ? `graph-${selectedId}` : `growth-${selectedId}`;
      const target = (preferred && !preferred.closest('[hidden]') ? preferred : null) ?? root.querySelector<HTMLElement>(`#${CSS.escape(fallbackId)}`) ?? root.querySelector<HTMLElement>(`#view-${mode}`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'nearest' });
    });
  };

  const anyBranchOpen = openBranches.size > 0;
  const handleFoldAll = () => {
    if (anyBranchOpen) setOpenBranches(new Set());
    else setOpenBranches(new Set(model.branches.map((b) => b.id)));
  };

  const selectedMessage = model.messages.get(selectedId) ?? model.messages.get(model.topicId)!;
  const selectedArtifacts = useMemo(
    () => model.artifacts.filter((a) => a.sourceId === selectedMessage.id),
    [model.artifacts, selectedMessage.id],
  );
  const selectedReplacement = model.replacements.get(selectedMessage.id);
  const messageCount = Math.max(0, model.messageOrder.length - 1);
  const panelCount = activeView === 'list' ? model.branches.length : messageCount;
  const panelCountLabel = activeView === 'list' ? 'Branches' : 'Messages';

  return (
    <div
      ref={containerRef}
      className="ib-tt-root-wrap"
      data-topic-tree-view=""
      onFocus={(e) => {
        const container = containerRef.current;
        if (!container || !(e.target instanceof HTMLElement)) return;
        if (e.target.closest('dialog[open]')) return;
        const bar = container.querySelector<HTMLElement>('.ib-tt-topbar');
        const scroller = container.closest<HTMLElement>('.ib-pbody');
        ensureFocusUnobscured(e.target, bar, scroller);
      }}
    >
      <div className="ib-tt-topbar">
        {onBackToThread && (
          <button
            type="button"
            className="ib-tt-control"
            data-topic-tree-back=""
            onClick={onBackToThread}
          >
            <TopicIcon name="back" small />
            Back to thread
          </button>
        )}
        <div className="ib-tt-hero-meta">
          {model.isSynthetic && (
            <span className="ib-tt-demo">
              <TopicIcon name="beaker" small />
              Sample topic · Synthetic fixtures
            </span>
          )}
          <span className="ib-tt-quiet">{model.subtitle}</span>
        </div>
        <div className="ib-tt-support-actions">
          {onOpenNativeArtifacts && (
            <button
              type="button"
              id="artifacts-control"
              className="ib-tt-control"
              aria-label={`Open the thread's Artifacts (${model.artifacts.length})`}
              onClick={openNativeArtifacts}
            >
              <TopicIcon name="attachment" small />
              <span className="ib-tt-action-label">Artifacts</span>
              <span className="ib-tt-counter" aria-hidden="true">
                {model.artifacts.length}
              </span>
            </button>
          )}
          <button
            type="button"
            id="timeline-control"
            className="ib-tt-control"
            aria-haspopup="dialog"
            onClick={() => handleFocusTimeline(null)}
          >
            <TopicIcon name="timeline" small />
            <span className="ib-tt-action-label">Timeline</span>
          </button>
        </div>
      </div>

      <div className="ib-tt-main">
        <div className="ib-tt-layout">
          <section className="ib-tt-panel" id="tree" aria-labelledby="tree-title">
            <header className="ib-tt-panel-heading ib-tt-tree-heading">
              <h2 id="tree-title" ref={headingRef} tabIndex={-1}>
                Topic tree
              </h2>
              <span className="ib-tt-counter" id="branch-count" aria-label={panelCountLabel}>
                {panelCount}
              </span>
              <div className="ib-tt-tree-tools">
                {activeView === 'list' && (
                  <button type="button" className="ib-tt-control" id="fold" onClick={handleFoldAll}>
                    {anyBranchOpen ? 'Collapse all' : 'Expand all'}
                  </button>
                )}
                <div
                  className="ib-tt-view-choice"
                  id="view-choice"
                  ref={viewToolbarRef}
                  role="toolbar"
                  aria-label="Topic view"
                  {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
                >
                  {VIEW_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      id={`view-${mode.id}`}
                      className="ib-tt-control"
                      aria-controls={mode.controls}
                      aria-pressed={activeView === mode.id}
                      onClick={() => setView(mode.id)}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            </header>

            {activeView === 'list' && (
              <TopicListView
                model={model}
                selectedId={selectedId}
                selectedSourceId={selectedSourceId}
                openBranches={openBranches}
                onToggleBranch={(branchId, open) => {
                  setOpenBranches((prev) => {
                    const next = new Set(prev);
                    if (open) next.add(branchId);
                    else next.delete(branchId);
                    return next;
                  });
                }}
                onSelectMessage={(id, src) => selectMessage(id, src, true)}
              />
            )}

            {activeView === 'tree' && (
              <TopicReplyTreeView
                model={model}
                selectedId={selectedId}
                selectedChain={selectedChain}
                onSelectMessage={(id, src) => selectMessage(id, src, true)}
              />
            )}

            {activeView === 'growth' && (
              <TopicGrowthView
                model={model}
                selectedId={selectedId}
                selectedChain={selectedChain}
                activeArtifactKey={activeArtifactKey}
                onSelectMessage={(id, src) => selectMessage(id, src, true)}
                onOpenArtifact={handleFocusFruit}
              />
            )}
          </section>

          <aside className="ib-tt-rail" aria-label="Topic details">
            <section className="ib-tt-panel" id="questions" aria-labelledby="questions-title">
              <header className="ib-tt-panel-heading">
                <TopicIcon name="question" small />
                <h2 id="questions-title" tabIndex={-1}>
                  Open questions
                </h2>
                <span className="ib-tt-counter" aria-hidden="true">
                  {model.openQuestionRows.length}
                </span>
              </header>
              {model.openQuestionRows.length > 0 ? (
                <ul className="ib-tt-rail-list" id="open-list">
                  {model.openQuestionRows.map((row) => {
                    const rowKey = row.key ? `${row.id}:${row.key}` : row.id;
                    const sourceId = row.key ? `open-${row.id}-${row.key}` : `open-${row.id}`;
                    return (
                      <li key={rowKey}>
                        <a
                          id={sourceId}
                          href={topicMessageHash(model.seed, row.id)}
                          className="ib-tt-rail-link"
                          data-topic-msg={row.id}
                          aria-current={selectedSourceId === sourceId ? 'location' : undefined}
                          onClick={(e) => {
                            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                            e.preventDefault();
                            selectMessage(row.id, sourceId, true);
                          }}
                        >
                          <span>
                            <strong>{row.title}</strong>
                            <small>{row.branchName}</small>
                          </span>
                          <TopicIcon name="chevron" small />
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="ib-tt-branch-empty ib-tt-rail-empty">No open questions.</p>
              )}
            </section>

            <section className="ib-tt-panel" id="replaced" aria-labelledby="replaced-title">
              <header className="ib-tt-panel-heading ib-tt-replacements">
                <TopicIcon name="replace" small />
                <h2 id="replaced-title" tabIndex={-1}>
                  Replaced decisions
                </h2>
                <span className="ib-tt-counter" aria-hidden="true">
                  {model.replacements.size}
                </span>
              </header>
              {model.replacements.size > 0 ? (
                <ul className="ib-tt-rail-list" id="replaced-list">
                  {[...model.replacements.values()].map((rep) => {
                    const oldMsg = model.messages.get(rep.oldId);
                    const sourceId = `replace-${rep.targetId}`;
                    return (
                      <li key={rep.oldId}>
                        <a
                          id={sourceId}
                          href={topicMessageHash(model.seed, rep.targetId)}
                          className="ib-tt-rail-link"
                          data-topic-msg={rep.targetId}
                          aria-current={selectedSourceId === sourceId ? 'location' : undefined}
                          onClick={(e) => {
                            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                            e.preventDefault();
                            selectMessage(rep.targetId, sourceId, true);
                          }}
                        >
                          <span>
                            <strong>{oldMsg?.title ?? rep.oldId}</strong>
                            <small>{rep.branchName} · View replacement</small>
                          </span>
                          <TopicIcon name="chevron" small />
                        </a>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="ib-tt-branch-empty ib-tt-rail-empty">No replaced decisions.</p>
              )}
            </section>

            <section className="ib-tt-panel" id="preview" aria-labelledby="preview-label">
              <header className="ib-tt-panel-heading">
                <TopicIcon name="message" small />
                <h2 id="preview-label">Message preview</h2>
              </header>
              <div className="ib-tt-preview-body">
                {selectedMessage.status !== 'message' && (
                  <span className={`ib-tt-badge ib-tt-badge-${selectedMessage.status}`} id="preview-status">
                    <TopicIcon name={statusIconName(selectedMessage.status)} small />
                    {TOPIC_STATUS_LABELS[selectedMessage.status]}
                  </span>
                )}
                <h3 id="preview-title" ref={previewTitleRef} tabIndex={-1}>
                  {selectedMessage.title}
                </h3>
                <p id="preview-text">{selectedMessage.body}</p>

                {selectedArtifacts.length > 0 && (
                  <ul className="ib-tt-preview-references" id="preview-references" role="list" aria-label="Message artifacts">
                    {selectedArtifacts.map((art) => (
                      <li key={art.key}>
                        {onOpenNativeArtifacts ? (
                          <button
                            type="button"
                            className="ib-tt-control"
                            data-reference={art.key}
                            aria-label={`${art.number}. ${art.title} — open in Artifacts`}
                            onClick={openNativeArtifacts}
                          >
                            <TopicIcon name="attachment" small />
                            {art.number}. {art.title}
                          </button>
                        ) : (
                          <span className="ib-tt-control" data-reference={art.key}>
                            <TopicIcon name="attachment" small />
                            {art.number}. {art.title}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {selectedReplacement && (
                  <a
                    id="preview-open-replacement"
                    href={topicMessageHash(model.seed, selectedReplacement.targetId)}
                    className="ib-tt-replacement-preview"
                    data-topic-msg={selectedReplacement.targetId}
                    onClick={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                      e.preventDefault();
                      selectMessage(selectedReplacement.targetId, null, true);
                    }}
                  >
                    <TopicIcon name="replace" small />
                    View replacement
                  </a>
                )}

                <div className="ib-tt-preview-foot-links">
                  <button type="button" id="preview-back" className="ib-tt-preview-back" onClick={handleBackToSource}>
                    <TopicIcon name="back" small />
                    Back to source
                  </button>
                  {onOpenMessageInThread && (
                    <button
                      type="button"
                      className="ib-tt-preview-back"
                      data-open-in-thread={selectedMessage.id}
                      onClick={() => onOpenMessageInThread(selectedMessage.id)}
                    >
                      <TopicIcon name="chevron" small />
                      Open in thread
                    </button>
                  )}
                </div>
              </div>
            </section>
          </aside>
        </div>
      </div>

      <TopicTimelineDialog
        open={timelineOpen}
        model={model}
        highlightArtifactKey={timelineHighlightKey}
        onClose={() => setTimelineOpen(false)}
        onSelectSource={(src, key) => (key ? handleFocusFruit(key) : selectMessage(src, null, true))}
        onOpenNativeArtifacts={onOpenNativeArtifacts ? openNativeArtifacts : undefined}
        onExportMarkdown={onExportTimelineMarkdown}
      />
    </div>
  );
});
