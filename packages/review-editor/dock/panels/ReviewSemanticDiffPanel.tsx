import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  SemanticDiffBinaryChange,
  SemanticDiffChange,
  SemanticDiffOkResponse,
} from '@plannotator/shared/semantic-diff-types';
import { useReviewState } from '../ReviewStateContext';
import { loadReviewSemanticDiff } from '../../semDiff/semanticDiffSource';
import { useReviewFileSource } from '../../hooks/useReviewFileSource';
import {
  SemanticDiffRows,
  groupSemanticChangesByFile,
  lineSelectionForChange,
  statusWord,
  useSemanticRowWindow,
  type SemanticOpenLine,
} from './semanticDiffShared';
import { SemanticDiffPath } from './SemanticDiffPath';


type LoadState =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; data: SemanticDiffOkResponse }
  | { status: 'empty'; data: SemanticDiffOkResponse }
  | { status: 'error'; error: Error };

const UNREAD_REASON: Record<string, string> = {
  generated: 'generated file, skipped',
  'too-large': 'too large to read',
  unreadable: 'could not be loaded',
  'timed-out': 'took too long',
};

function unreadLine(data: SemanticDiffOkResponse): { text: string; detail: string } | null {
  const unread = data.unreadFiles ?? [];
  if (unread.length === 0) return null;
  return {
    text: `Couldn't read ${unread.length} ${unread.length === 1 ? 'file' : 'files'}`,
    detail: unread.map((file) => `${file.path}: ${UNREAD_REASON[file.reason] ?? file.reason}`).join('\n'),
  };
}

/** Kinds the engine finds beyond the ones the summary always named. */
const MORE_KINDS = ['moved & edited', 'reformatted', 'extracted', 'inlined'];

export function formatSummary(data: SemanticDiffOkResponse): string {
  const summary = data.summary;
  const parts = [
    `${summary.added} added`,
    `${summary.modified} modified`,
    `${summary.deleted} deleted`,
  ];
  if (summary.renamed > 0) parts.push(`${summary.renamed} renamed`);
  if (summary.moved > 0) parts.push(`${summary.moved} moved`);
  if (summary.reordered > 0) parts.push(`${summary.reordered} reordered`);
  for (const kind of MORE_KINDS) {
    const count = data.changes.filter((change) => change.changeType === kind).length;
    // In the row's own words, except "moved, edited", which in a comma list would read as two kinds.
    if (count > 0) parts.push(`${count} ${kind === 'moved & edited' ? kind : statusWord(kind)}`);
  }
  if (summary.binary > 0) parts.push(`${summary.binary} binary`);
  if (summary.orphan > 0) parts.push(`${summary.orphan} orphans`);
  return `Summary: ${parts.join(', ')} across ${summary.fileCount} files`;
}

function formatLoadError(error: Error): string {
  return error.message || 'Semantic diff failed.';
}


export function ReviewSemanticDiffPanel() {
  const state = useReviewState();
  const loadSource = useReviewFileSource(state);
  const {
    rawPatch,
    semanticDiffAvailable,
    onSemanticDiffLoadError,
    onSemanticDiffLoadSuccess,
    openDiffFile,
    onLineSelection,
    revealInAllChanges,
    openRepoFileAt,
    powerUp,
    rejectPowerUpLink,
  } = state;
  const [loadState, setLoadState] = useState<LoadState>({ status: 'idle' });
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!semanticDiffAvailable) return;

    const controller = new AbortController();
    setLoadState({ status: 'loading' });

    loadReviewSemanticDiff(controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        onSemanticDiffLoadSuccess();
        setLoadState(data.changes.length === 0 && data.binaryChanges.length === 0
          ? { status: 'empty', data }
          : { status: 'ready', data });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error('Failed to load semantic diff:', error);
        if (onSemanticDiffLoadError()) return;
        setLoadState({ status: 'error', error: error instanceof Error ? error : new Error(String(error)) });
      });

    return () => controller.abort();
  }, [
    rawPatch,
    powerUp,
    retryCount,
    semanticDiffAvailable,
    onSemanticDiffLoadError,
    onSemanticDiffLoadSuccess,
  ]);

  const groupedChanges = useMemo(() => {
    if (loadState.status !== 'ready' && loadState.status !== 'empty') return [];
    return groupSemanticChangesByFile(loadState.data.changes, loadState.data.binaryChanges);
  }, [loadState]);
  const rowWindow = useSemanticRowWindow(groupedChanges.reduce((sum, group) => sum + group.changes.length + group.binaryChanges.length, 0));

  const openChange = useCallback((change: SemanticDiffChange) => {
    const range = lineSelectionForChange(change);
    if (revealInAllChanges && range) {
      revealInAllChanges(change.filePath, range);
      return;
    }
    openDiffFile(change.filePath);
    onLineSelection(range);
  }, [openDiffFile, onLineSelection, revealInAllChanges]);
  const openLine = useMemo<SemanticOpenLine | undefined>(
    () => (revealInAllChanges ? (path, line, side) => revealInAllChanges(path, { start: line, end: line, side }) : undefined),
    [revealInAllChanges],
  );

  const openBinaryChange = useCallback((change: SemanticDiffBinaryChange) => {
    openDiffFile(change.filePath);
    onLineSelection(null);
  }, [openDiffFile, onLineSelection]);

  if (!semanticDiffAvailable) return null;

  if (loadState.status === 'idle' || loadState.status === 'loading') {
    return (
      <div className="semantic-diff-panel">
        <div className="semantic-diff-terminal" aria-live="polite">
          <div className="semantic-diff-loading">Running semantic diff...</div>
        </div>
      </div>
    );
  }

  if (loadState.status === 'error') {
    return (
      <div className="semantic-diff-panel">
        <div className="semantic-diff-terminal" aria-live="polite">
          <div className="semantic-diff-error" role="alert">
            Semantic diff failed: {formatLoadError(loadState.error)}
          </div>
          <button
            type="button"
            className="semantic-diff-retry"
            onClick={() => setRetryCount((count) => count + 1)}
          >
            ↻ retry
          </button>
        </div>
      </div>
    );
  }

  if (loadState.status !== 'ready' && loadState.status !== 'empty') return null;
  const { data } = loadState;
  const unread = unreadLine(data);
  // Files in order, each with the rows left in the window; a file past it is not mounted yet.
  let budget = rowWindow.shown;
  const shownGroups = groupedChanges.flatMap((group) => {
    if (budget <= 0) return [];
    const limit = budget;
    budget -= group.changes.length + group.binaryChanges.length;
    return [{ group, limit }];
  });

  return (
    <div className="semantic-diff-panel">
      <div className="semantic-diff-terminal" aria-label="Semantic diff">
        {shownGroups.map(({ group, limit }) => (
          <section className="semantic-diff-file" key={group.filePath}>
            <header className="semantic-diff-file-header">
              <SemanticDiffPath filePath={group.filePath} />
            </header>
            <div className="semantic-diff-rows">
              <SemanticDiffRows
                changes={group.changes}
                binaryChanges={group.binaryChanges}
                onOpenChange={openChange}
                onOpenBinary={openBinaryChange}
                loadSource={loadSource}
                onOpenLine={openLine}
                onOpenFile={openRepoFileAt}
                onReject={rejectPowerUpLink}
                limit={limit}
              />
            </div>
          </section>
        ))}
        {rowWindow.end}

        {loadState.status === 'empty' && (
          <div className="semantic-diff-empty">
            {data.unreadFiles?.length ? 'No semantic changes found in the files that could be read.' : 'No semantic changes found.'}
          </div>
        )}
        <div className="semantic-diff-summary">{formatSummary(data)}</div>
        {unread && (
          <div className="semantic-diff-unread" title={unread.detail} data-semantic-unread={data.unreadFiles!.length}>
            {unread.text}
          </div>
        )}
      </div>
    </div>
  );
}
