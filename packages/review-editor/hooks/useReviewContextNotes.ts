import { useCallback, useEffect, useMemo, useState } from 'react';
import { isContextAnnotation } from '@plannotator/core/external-annotation';
import type { CodeAnnotation } from '@plannotator/ui/types';
import { captureAnchor, reanchorCodeAnnotations } from '@plannotator/ui/utils/codeAnnotationAnchor';
import type { DiffFile } from '../types';
import { annotationMatchesPrScope } from '../utils/annotationScope';

interface ObservedNote {
  target: string;
  first: CodeAnnotation;
  live: CodeAnnotation;
  anchored: CodeAnnotation;
}

function sameLocation(a: CodeAnnotation, b: CodeAnnotation): boolean {
  return (a.scope ?? 'line') === (b.scope ?? 'line') && a.filePath === b.filePath
    && a.side === b.side && a.lineStart === b.lineStart && a.lineEnd === b.lineEnd;
}

function sameNote(a: CodeAnnotation, b: CodeAnnotation): boolean {
  return a.id === b.id || (
    a.source === b.source && a.type === b.type && sameLocation(a, b)
    && a.text === b.text && a.suggestedCode === b.suggestedCode
  );
}

export function useReviewContextNotes({
  externalAnnotations,
  target,
  prUrl,
  prDiffScope,
  snapshotId,
  files,
}: {
  externalAnnotations: readonly CodeAnnotation[];
  target: string | undefined;
  prUrl: string | undefined;
  prDiffScope: string | undefined;
  snapshotId: string | undefined;
  files: readonly DiffFile[];
}) {
  const [observed, setObserved] = useState(() => new Map<string, ObservedNote>());
  const [restored, setRestored] = useState(() => new Map<string, CodeAnnotation[]>());
  const externalNotes = useMemo(() => externalAnnotations.filter(isContextAnnotation), [externalAnnotations]);

  useEffect(() => {
    if (!target || externalNotes.length === 0) return;
    setObserved(previous => {
      let next = previous;
      for (const live of externalNotes) {
        const known = previous.get(live.id);
        // The external stream spans the session. A note stays with the review
        // target where it first appeared, even if that file is in another diff.
        if (known && (known.target !== target || known.live === live)) continue;
        if (!annotationMatchesPrScope(live, prUrl, prDiffScope)) continue;
        const anchor = known && sameLocation(known.live, live)
          ? {
              anchorText: known.anchored.anchorText,
              anchorContext: known.anchored.anchorContext,
              anchorSnapshot: known.anchored.anchorSnapshot,
            }
          : { ...captureAnchor(live, files), anchorSnapshot: snapshotId };
        if (next === previous) next = new Map(previous);
        next.set(live.id, { target, first: known?.first ?? live, live, anchored: { ...live, ...anchor } });
      }
      return next;
    });
  }, [externalNotes, target, prUrl, prDiffScope, files, snapshotId]);

  const contextNotes = useMemo(() => {
    if (!target) return [];
    const live = externalNotes.flatMap(note => {
      const known = observed.get(note.id);
      return known?.target === target ? [known.anchored] : [];
    });
    const seenHere = [...observed.values()].filter(note => note.target === target);
    const recovered = (restored.get(target) ?? []).filter(note =>
      // Remember the first live version so removing or editing a re-delivered
      // note cannot bring its saved copy back.
      !seenHere.some(({ first, live }) => sameNote(note, first) || sameNote(note, live)),
    );
    return reanchorCodeAnnotations([...recovered, ...live], files, { currentSnapshot: snapshotId })
      .filter(note => !note.outdated);
  }, [externalNotes, observed, restored, files, snapshotId, target]);

  const restoreContextNotes = useCallback((saved: readonly CodeAnnotation[] | undefined, patchChanged: boolean) => {
    if (!target || !saved?.length) return;
    const usable = reanchorCodeAnnotations(saved, files, { currentSnapshot: snapshotId, patchChanged })
      .filter(note => !note.outdated && annotationMatchesPrScope(note, prUrl, prDiffScope));
    if (usable.length === 0) return;
    setRestored(previous => {
      const current = previous.get(target) ?? [];
      const fresh = usable.filter(note => !current.some(existing => sameNote(note, existing)));
      return fresh.length ? new Map(previous).set(target, [...current, ...fresh]) : previous;
    });
  }, [target, files, snapshotId, prUrl, prDiffScope]);

  const editRestoredContextNote = useCallback((id: string, updates: Partial<CodeAnnotation>) => {
    if (!target) return;
    setRestored(previous => {
      const current = previous.get(target);
      if (!current) return previous;
      return new Map(previous).set(target, current.map(note => note.id === id ? { ...note, ...updates } : note));
    });
  }, [target]);

  const deleteRestoredContextNote = useCallback((id: string) => {
    if (!target) return;
    setRestored(previous => {
      const current = previous.get(target);
      if (!current) return previous;
      return new Map(previous).set(target, current.filter(note => note.id !== id));
    });
  }, [target]);

  return { contextNotes, restoreContextNotes, editRestoredContextNote, deleteRestoredContextNote };
}
