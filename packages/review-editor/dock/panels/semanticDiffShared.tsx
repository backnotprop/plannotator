import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpDown, ArrowUpRight, Minus, MoveRight, PenLine, Pilcrow, Plus, type LucideIcon } from 'lucide-react';
import type { SelectedLineRange } from '@plannotator/ui/types';
import type {
  SemanticDiffBinaryChange,
  SemanticDiffChange,
} from '@plannotator/shared/semantic-diff-types';
import { CodeSnippetPreview } from '@plannotator/ui/components/CodeSnippetPreview';
import { useHoverPreview } from '@plannotator/ui/hooks/useHoverPreview';
import { POWER_UP_PROVIDER_NAMES } from '@plannotator/ui/components/settings/SemanticDiffsTab';
import type { ReviewFileSource, ReviewFileSourceLoader } from '../../hooks/useReviewFileSource';

const CHANGE_ICONS: Record<string, LucideIcon> = {
  added: Plus,
  deleted: Minus,
  moved: MoveRight,
  renamed: PenLine,
  modified: PenLine,
  reordered: ArrowUpDown,
  reformatted: Pilcrow,
  extracted: ArrowUpRight,
  inlined: ArrowDownLeft,
};

export function ChangeIcon({ changeType }: { changeType: string }) {
  const kind = changeType === 'extracted' || changeType === 'inlined' || changeType === 'reordered' ? changeType : getChangeClass(changeType);
  const Icon = CHANGE_ICONS[kind] ?? PenLine;
  return <Icon className={`semantic-diff-symbol semantic-diff-symbol-${getChangeClass(changeType)}`} size={14} strokeWidth={1.75} aria-hidden="true" />;
}

const SHORT_STATUS: Record<string, string> = { 'moved & edited': 'moved, edited' };

export function statusWord(changeType: string): string {
  return SHORT_STATUS[changeType] ?? changeType;
}

export function getChangeClass(changeType: string): string {
  if (changeType.includes('added')) return 'added';
  if (changeType.includes('deleted')) return 'deleted';
  if (changeType.includes('renamed')) return 'renamed';
  if (changeType === 'moved & edited') return 'modified';
  if (changeType.includes('moved')) return 'moved';
  if (changeType.includes('reordered')) return 'reordered';
  if (changeType === 'reformatted') return 'reformatted';
  if (changeType === 'extracted' || changeType === 'inlined') return 'moved';
  return 'modified';
}

export function getDisplayName(change: SemanticDiffChange): string {
  if (change.oldEntityName && change.oldEntityName !== change.entityName) {
    return `${change.oldEntityName} -> ${change.entityName}`;
  }
  return change.entityName;
}

export function getBinaryDisplayName(change: SemanticDiffBinaryChange): string {
  if (change.oldFilePath && change.oldFilePath !== change.filePath) {
    return `${change.oldFilePath} -> ${change.filePath}`;
  }
  return 'file';
}

export function getBinaryStatus(change: SemanticDiffBinaryChange): string {
  return change.fileStatus || change.changeType;
}

export function lineSelectionForChange(change: SemanticDiffChange): SelectedLineRange | null {
  const deleted = change.changeType === 'deleted';
  const start = deleted ? change.oldStartLine : change.startLine;
  const end = deleted ? change.oldEndLine : change.endLine;
  if (!start || start < 1) return null;

  return {
    start,
    end: end && end >= start ? end : start,
    side: deleted ? 'deletions' : 'additions',
  };
}

/**
 * Orphan = module-level change sem couldn't attach to a named entity. Sem hides
 * these by default (only the summary count surfaces them); we do the same.
 */
export function isOrphanChange(change: SemanticDiffChange): boolean {
  return change.entityType === 'orphan';
}

export interface SemanticDiffGroup {
  filePath: string;
  changes: SemanticDiffChange[];
  binaryChanges: SemanticDiffBinaryChange[];
}

/** Group changes by file, preserving order and dropping orphan (module-level) rows. */
export function groupSemanticChangesByFile(
  changes: SemanticDiffChange[],
  binaryChanges: SemanticDiffBinaryChange[],
): SemanticDiffGroup[] {
  const groups: SemanticDiffGroup[] = [];
  const byPath = new Map<string, SemanticDiffGroup>();
  const getGroup = (filePath: string) => {
    const existing = byPath.get(filePath);
    if (existing) return existing;

    const next: SemanticDiffGroup = { filePath, changes: [], binaryChanges: [] };
    byPath.set(filePath, next);
    groups.push(next);
    return next;
  };

  for (const change of changes) {
    if (isOrphanChange(change)) continue;
    getGroup(change.filePath).changes.push(change);
  }
  for (const change of binaryChanges) {
    getGroup(change.filePath).binaryChanges.push(change);
  }

  return groups;
}

/**
 * One entity row. With a `loadSource`, resting the pointer on (or focusing)
 * the row opens the entity's source: its line range on the side it lives on
 * (the old file for a deletion), through the shared code hover preview.
 */
function SemanticDiffChangeRow({
  change,
  onOpenChange,
  loadSource,
  onOpenLine,
  onOpenFile,
  onReject,
}: {
  change: SemanticDiffChange;
  onOpenChange: (change: SemanticDiffChange) => void;
  loadSource?: ReviewFileSourceLoader;
  onOpenLine?: SemanticOpenLine;
  onOpenFile?: SemanticOpenFile;
  onReject?: (candidateId: string) => void;
}) {
  const range = lineSelectionForChange(change);
  const linked = change.origin === 'second-opinion';
  const band = change.band === 'very-likely' ? 'Very likely' : change.band === 'likely' ? 'Likely' : '';
  const model = change.model?.split(' ')[0]?.replace(/^jev.*/, 'Jev').replace(/^clef.*/, 'Clef').replace(/^gpt-6-luna.*$/, POWER_UP_PROVIDER_NAMES.openai) ?? 'the model';
  const sourcePath = change.changeType === 'deleted' ? change.oldFilePath ?? change.filePath : change.filePath;
  const sourcePreview = useHoverPreview<ReviewFileSource>(
    () => (loadSource && range ? loadSource(sourcePath, range.side === 'deletions' ? 'old' : 'new') : Promise.resolve(null)),
    Boolean(loadSource && range),
  );
  // A name cut off by the column is given whole in the row's title, above its place.
  const nameRef = useRef<HTMLSpanElement | null>(null);
  const [cut, setCut] = useState(false);
  const enter = () => {
    const name = nameRef.current;
    setCut(name != null && name.scrollWidth > name.clientWidth);
    sourcePreview.onEnter();
  };
  const place = `${change.filePath}${change.startLine ? `:${change.startLine}` : ''}`;
  return (
    <>
      <button
        type="button"
        className="semantic-diff-row"
        ref={(element) => { sourcePreview.anchorRef.current = element; }}
        onMouseEnter={enter}
        onMouseLeave={sourcePreview.onLeave}
        onFocus={enter}
        onBlur={sourcePreview.onLeave}
        onClick={() => {
          sourcePreview.dismiss();
          onOpenChange(change);
        }}
        title={cut ? `${change.container ? `${change.container}.` : ''}${getDisplayName(change)}\n${place}` : place}
      >
        <ChangeIcon changeType={change.changeType} />
        <span className="semantic-diff-kind">{change.entityType}</span>
        <span className="semantic-diff-name" ref={nameRef}>
          {change.container && <span className="semantic-diff-container">{change.container}.</span>}
          {getDisplayName(change)}
        </span>
        <span className="semantic-diff-status" data-semantic-origin={linked ? 'second-opinion' : undefined}>
          {statusWord(change.changeType)}
          {linked && band ? ` · ${band}` : ''}
        </span>
      </button>
      {sourcePreview.preview && range && (
        <CodeSnippetPreview
          anchorEl={sourcePreview.anchorRef.current}
          contents={sourcePreview.preview.contents}
          filepath={sourcePreview.preview.filepath}
          title={sourcePreview.preview.filepath}
          line={range.start}
          lineEnd={range.end > range.start ? range.end : undefined}
          onDismiss={sourcePreview.dismiss}
          {...sourcePreview.previewHandlers}
          onLineClick={onOpenLine ? (line) => {
            sourcePreview.dismiss();
            onOpenLine(sourcePath, line, range.side);
          } : undefined}
          actions={onOpenFile || (linked && onReject && change.candidateId) ? (
            <>
            {linked && (
              <span className="text-[10px]" data-power-up-linked="" title={`Linked by ${model}. The engine alone wasn't sure.`}>
                Linked by {model}{band ? ` · ${band}` : ''}
              </span>
            )}
            {linked && onReject && change.candidateId && (
              <button
                type="button"
                className="text-[10px] px-1.5 py-0.5 rounded hover:bg-muted hover:text-foreground"
                data-power-up-reject=""
                onClick={() => {
                  sourcePreview.dismiss();
                  onReject(change.candidateId!);
                }}
              >
                Not moved
              </button>
            )}
            {onOpenFile && (<button
              type="button"
              className="text-[10px] px-1.5 py-0.5 rounded hover:bg-muted hover:text-foreground"
              data-snippet-open-file=""
              onClick={() => {
                sourcePreview.dismiss();
                onOpenFile(sourcePath, range.start);
              }}
            >
              Open file
            </button>)}
            </>
          ) : undefined}
        />
      )}
    </>
  );
}

/** Rows mounted at first, and added each time the end of the list scrolls into view. */
export const SEMANTIC_ROW_WINDOW = 100;

/**
 * How many of `total` rows to mount: a file with thousands of declarations mounts a few screens of rows, and
 * more as its scroll container reaches `end` (an empty marker placed after the rows).
 */
export function useSemanticRowWindow(total: number): { shown: number; end: React.ReactNode } {
  const [shown, setShown] = useState(SEMANTIC_ROW_WINDOW);
  const endRef = useRef<HTMLDivElement | null>(null);
  const more = shown < total;
  useEffect(() => {
    const element = endRef.current;
    if (!more || !element) return;
    if (typeof IntersectionObserver === 'undefined') {
      setShown(total);
      return;
    }
    // Observed again after each step, so an end still in view keeps adding rows.
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShown((count) => count + SEMANTIC_ROW_WINDOW);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [more, shown, total]);
  // One pixel tall: some browsers never report a zero-area target as intersecting.
  return { shown: Math.min(shown, total), end: more ? <div ref={endRef} aria-hidden="true" data-semantic-rows-end="" style={{ height: 1 }} /> : null };
}

/** The terminal-style entity rows, shared by the semantic panel and the file-header popover. */
export type SemanticOpenLine = (path: string, line: number, side: 'deletions' | 'additions') => void;
export type SemanticOpenFile = (path: string, line: number) => void;

export function SemanticDiffRows({
  changes,
  binaryChanges,
  onOpenChange,
  onOpenBinary,
  loadSource,
  onOpenLine,
  onOpenFile,
  onReject,
  limit = Infinity,
}: {
  changes: SemanticDiffChange[];
  binaryChanges: SemanticDiffBinaryChange[];
  /** Mount only the first rows (changes, then binary files); see `useSemanticRowWindow`. */
  limit?: number;
  onOpenChange: (change: SemanticDiffChange) => void;
  onOpenBinary: (change: SemanticDiffBinaryChange) => void;
  /** Loads an entity's source for its hover preview; absent, rows have no preview (the file-header popover). */
  loadSource?: ReviewFileSourceLoader;
  /** Clicking a line of the hover preview: show it in the diff. */
  onOpenLine?: SemanticOpenLine;
  /** The hover preview's "Open file": the whole file at that line. */
  onOpenFile?: SemanticOpenFile;
  /** "Not moved" on a link the model made: retracts it and remembers. */
  onReject?: (candidateId: string) => void;
}) {
  return (
    <>
      {changes.slice(0, limit).map((change, index) => (
        <SemanticDiffChangeRow
          key={change.entityId ?? `${change.filePath}:${change.entityType}:${change.entityName}:${index}`}
          change={change}
          onOpenChange={onOpenChange}
          loadSource={loadSource}
          onOpenLine={onOpenLine}
          onOpenFile={onOpenFile}
          onReject={onReject}
        />
      ))}
      {binaryChanges.slice(0, Math.max(0, limit - changes.length)).map((change, index) => {
        const status = getBinaryStatus(change);
        return (
          <button
            type="button"
            className="semantic-diff-row"
            key={`${change.filePath}:binary:${index}`}
            onClick={() => onOpenBinary(change)}
            title={change.oldFilePath && change.oldFilePath !== change.filePath ? getBinaryDisplayName(change) : change.filePath}
          >
            <ChangeIcon changeType={status} />
            <span className="semantic-diff-kind">binary</span>
            <span className="semantic-diff-name">{getBinaryDisplayName(change)}</span>
            <span className="semantic-diff-status">{status}</span>
          </button>
        );
      })}
    </>
  );
}
