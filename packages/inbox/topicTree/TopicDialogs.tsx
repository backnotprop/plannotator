/**
 * The Topic Timeline modal: 6-kind toolbar filter, sticky header, unobscured focus
 * scroll, artifact #N independent highlight/jump to the source message, and full
 * canonical Markdown export. Files themselves open in the native Artifacts view.
 *
 * Follows Modern Web Guidance (`dialog`, `light-dismiss-a-dialog`,
 * `prevent-page-scroll-under-modal-dialog`, `toolbar`, `customize-scrollbar-color-and-thickness`).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { exportTopicTimelineMarkdown, formatUtcDateText, TIMELINE_UNKNOWN_TIME, topicMessageHash, type TopicTimelineKind, type TopicTreeModel } from './model';
import { timelineKindIconName, TopicIcon } from './icons';
import { ensureFocusUnobscured, useDialogLightDismiss, useRovingToolbar } from './navigation';

const TIMELINE_FILTERS: readonly { kind: 'all' | TopicTimelineKind; label: string }[] = [
  { kind: 'all', label: 'All' },
  { kind: 'Message', label: 'Messages' },
  { kind: 'Question', label: 'Questions' },
  { kind: 'Answer', label: 'Answers' },
  { kind: 'Replacement', label: 'Replacements' },
  { kind: 'Artifact', label: 'Artifacts' },
];

function useManagedModal(dialogRef: React.RefObject<HTMLDialogElement | null>, open: boolean, onClose: () => void) {
  useDialogLightDismiss(dialogRef, onClose);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          try {
            dialog.showModal();
          } catch {
            dialog.setAttribute('open', '');
          }
        } else {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [dialogRef, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !dialog.open) return;
      // Consume Escape so the outer Inbox thread Escape ladder does not also close Topic Tree.
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => dialog.removeEventListener('keydown', onKeyDown);
  }, [dialogRef, open, onClose]);
}

export interface TopicTimelineDialogProps {
  open: boolean;
  model: TopicTreeModel;
  highlightArtifactKey: string | null;
  onClose: () => void;
  /** Selects a row's source message; an artifact row also carries its provenance key so Growth highlights that fruit. */
  onSelectSource: (sourceId: string, artifactKey?: string | null) => void;
  /** Opens the thread's native Artifacts view; absent in a standalone render. */
  onOpenNativeArtifacts?: () => void;
  onExportMarkdown?: (markdown: string, filename: string) => void;
}

export function TopicTimelineDialog({
  open,
  model,
  highlightArtifactKey,
  onClose,
  onSelectSource,
  onOpenNativeArtifacts,
  onExportMarkdown,
}: TopicTimelineDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLLIElement>>(new Map());
  const [kindFilter, setKindFilter] = useState<'all' | TopicTimelineKind>('all');

  useManagedModal(dialogRef, open, onClose);
  useRovingToolbar(filtersRef, `${open}:${kindFilter}`);

  useEffect(() => {
    if (!open) return;
    if (highlightArtifactKey && kindFilter !== 'all') setKindFilter('all');
    requestAnimationFrame(() => {
      const targetRow = highlightArtifactKey ? rowRefs.current.get(highlightArtifactKey) : null;
      if (targetRow) {
        targetRow.focus({ preventScroll: true });
        targetRow.scrollIntoView?.({ block: 'center' });
      } else {
        if (dialogRef.current) dialogRef.current.scrollTop = 0;
        headingRef.current?.focus({ preventScroll: true });
      }
    });
  }, [open, highlightArtifactKey]);

  const kindCounts = useMemo(() => {
    const counts: Record<string, number> = { all: model.timeline.length };
    for (const row of model.timeline) counts[row.kind] = (counts[row.kind] ?? 0) + 1;
    return counts;
  }, [model.timeline]);

  const visibleEntries = useMemo(
    () => (kindFilter === 'all' ? model.timeline : model.timeline.filter((e) => e.kind === kindFilter)),
    [model.timeline, kindFilter],
  );

  const handleExport = () => {
    const text = exportTopicTimelineMarkdown(model);
    const slug = model.topicTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'topic';
    const filename = `${slug}-timeline.md`;
    if (onExportMarkdown) {
      onExportMarkdown(text, filename);
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <dialog
      ref={dialogRef}
      id="topic-timeline"
      className="ib-tt-support-dialog"
      aria-labelledby="timeline-heading"
      onClose={onClose}
      onFocus={(e) => {
        const dlg = dialogRef.current;
        if (dlg && e.target instanceof HTMLElement) {
          ensureFocusUnobscured(e.target, dlg.querySelector<HTMLElement>(':scope > header'), dlg);
        }
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <header>
        <h1 id="timeline-heading" ref={headingRef} tabIndex={-1}>
          Topic timeline
        </h1>
        <span className="ib-tt-counter" id="timeline-count" aria-hidden="true">
          {kindFilter === 'all' ? model.timeline.length : `${visibleEntries.length}/${model.timeline.length}`}
        </span>
        <button type="button" className="ib-tt-control" id="timeline-export" onClick={handleExport}>
          <TopicIcon name="download" small />
          Export Markdown
        </button>
        <button type="button" className="ib-tt-control ib-tt-icon-control" data-dismiss="" aria-label="Close timeline" onClick={onClose}>
          <TopicIcon name="close" />
        </button>
      </header>

      <div className="ib-tt-timeline-panel">
        <div
          className="ib-tt-timeline-filters"
          id="timeline-filters"
          ref={filtersRef}
          role="toolbar"
          aria-label="Filter timeline events"
          {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
        >
          {TIMELINE_FILTERS.map(({ kind, label }) => (
            <button
              key={kind}
              type="button"
              className="ib-tt-filter-chip"
              data-timeline-kind={kind}
              aria-pressed={kindFilter === kind}
              onClick={() => setKindFilter(kind)}
            >
              {label} <span className="ib-tt-chip-count">{kindCounts[kind] ?? 0}</span>
            </button>
          ))}
        </div>

        <ol className="ib-tt-timeline-list" id="timeline-list" role="list">
          {visibleEntries.map((row) => {
            const isCurrent = row.artifactKey !== null && highlightArtifactKey === row.artifactKey;
            return (
              <li
                key={row.id}
                id={row.artifactKey ? `timeline-artifact-${row.artifactKey}` : undefined}
                ref={(el) => {
                  if (!row.artifactKey) return;
                  if (el) rowRefs.current.set(row.artifactKey, el);
                  else rowRefs.current.delete(row.artifactKey);
                }}
                className="ib-tt-timeline-entry"
                data-kind={row.kind}
                data-reference={row.artifactKey ?? undefined}
                data-current={isCurrent ? '' : undefined}
                tabIndex={row.artifactKey ? -1 : undefined}
              >
                {row.at ? (
                  <time dateTime={row.at}>{formatUtcDateText(row.at)}</time>
                ) : (
                  <span className="ib-tt-timeline-unknown">{TIMELINE_UNKNOWN_TIME}</span>
                )}
                <span className="ib-tt-timeline-kind">
                  <TopicIcon name={timelineKindIconName(row.kind)} small />
                  {row.kind}
                </span>
                <a
                  href={topicMessageHash(model.seed, row.sourceId)}
                  className="ib-tt-source-link"
                  data-topic-msg={row.sourceId}
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    onClose();
                    onSelectSource(row.sourceId, row.artifactKey);
                  }}
                >
                  <TopicIcon name="chevron" small />
                  {row.label}
                </a>
                {row.artifactKey && onOpenNativeArtifacts && (
                  <button
                    type="button"
                    className="ib-tt-control ib-tt-timeline-jump"
                    data-open-artifact={row.artifactKey}
                    onClick={() => {
                      onClose();
                      onOpenNativeArtifacts();
                    }}
                  >
                    Open in Artifacts
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </dialog>
  );
}
