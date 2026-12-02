import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileDiffMetadata } from '@pierre/diffs';
import { useConfigValue } from '@plannotator/ui/config';
import type { DiffFileStatus } from '../types';
import type { ReviewFileContents } from '../hooks/useFileContents';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';
import { semanticChoiceKey, type SemanticChoices } from '../semDiff/semanticChoices';
import { openHeldFolds, semanticFileDiff, type HeldRange } from '../semDiff/semanticDrawing';
import type { SemanticFileSwitch } from './SemanticFileBadge';
import { hashString } from '../utils/hashString';
import { joinReading } from '../utils/readingEngaged';

type Landed = { key: string; result: SemDiffResult; drawn: FileDiffMetadata; on: boolean };
type TabSemantic = { key: string; phase: 'working' } | Landed;

interface Options {
  client: SemDiffClient | null | undefined;
  choices: SemanticChoices | undefined;
  filePath: string;
  oldPath?: string;
  status?: DiffFileStatus;
  patch: string;
  fileContents: ReviewFileContents | null;
  /** The plain diff over the whole texts (not partial once the texts fit the patch). */
  plain: FileDiffMetadata;
  /** The tab's scroller: scrolling it counts as reading. */
  scroller: HTMLElement | null;
  /** Old-side lines a comment, note or the selection sits on: a moved block holding one draws open. */
  held: readonly HeldRange[];
}

/**
 * A file's own tab draws its semantic result as All changes does (`semanticFileDiff`), with the
 * same "Show in the diff" switch, shared with All changes through `choices`. The late-result rule
 * holds here too: a result that lands before the person has engaged with the tab is drawn; one
 * that lands after is offered off in the chip. Nothing at all without a client, with "Show moved &
 * renamed code" off, for a file the engine does not read, an added or deleted file, or without
 * whole texts that fit the patch (a static patch review): the plain diff, as before.
 */
export function useSingleFileSemantic({ client, choices, filePath, oldPath, status, patch, fileContents, plain, scroller, held }: Options): {
  fileDiff: FileDiffMetadata;
  semantic: SemanticFileSwitch | undefined;
} {
  const enabled = useConfigValue('diffSemantic');
  const key = semanticChoiceKey(filePath, patch);
  const texts = fileContents?.forPath === filePath && fileContents.old != null && fileContents.new != null ? fileContents : null;
  const eligible = !!client && enabled && (status === 'modified' || status === 'renamed') && !plain.isPartial && texts != null && client.supports(filePath);
  const [state, setState] = useState<TabSemantic | null>(null);
  const current = state?.key === key ? state : null;

  // Engaged: a wheel, touch, key, press or focus in a comment box since the file was drawn, or the tab scrolled.
  const engagedRef = useRef(false);
  const readingRef = useRef<ReturnType<typeof joinReading> | null>(null);
  useEffect(() => {
    engagedRef.current = false;
    const reading = scroller ? joinReading(scroller) : null;
    readingRef.current = reading;
    const engage = () => {
      engagedRef.current = true;
      reading?.engage();
    };
    const focused = (event: FocusEvent) => {
      const target = event.composedPath()[0];
      if (target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLTextAreaElement)) engage();
    };
    const moved = () => {
      if ((scroller?.scrollTop ?? 0) > 0) engage();
    };
    const types = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of types) document.addEventListener(type, engage, { capture: true, passive: true });
    document.addEventListener('focusin', focused, true);
    scroller?.addEventListener('scroll', moved, { passive: true });
    return () => {
      for (const type of types) document.removeEventListener(type, engage, { capture: true });
      document.removeEventListener('focusin', focused, true);
      scroller?.removeEventListener('scroll', moved);
      reading?.leave();
      if (readingRef.current === reading) readingRef.current = null;
    };
  }, [scroller, key]);

  // "Show moved & renamed code" switched on with the tab open: asked for, so drawn at once.
  const wasEnabledRef = useRef(enabled);
  const askedRef = useRef(false);
  if (wasEnabledRef.current !== enabled) {
    askedRef.current = enabled;
    wasEnabledRef.current = enabled;
  }

  const choicesRef = useRef(choices);
  choicesRef.current = choices;
  const oldText = texts?.old ?? null;
  const newText = texts?.new ?? null;
  useEffect(() => {
    if (!eligible || oldText == null || newText == null || !client) {
      setState(null);
      return;
    }
    const controller = new AbortController();
    setState({ key, phase: 'working' });
    void client.diff(filePath, oldText, newText, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      const drawn = result
        ? semanticFileDiff(result, { path: filePath, oldPath }, oldText, newText, `${filePath}#semantic#${hashString(patch)}#${hashString(result.patch)}`)
        : null;
      if (!result || !drawn) {
        setState(null);
        return;
      }
      const choice = choicesRef.current?.get(key);
      const engaged = engagedRef.current || readingRef.current?.engaged() === true || (scroller?.scrollTop ?? 0) > 0;
      const on = choice ?? (askedRef.current || !engaged);
      askedRef.current = false;
      setState({ key, result, drawn, on });
    });
    return () => controller.abort();
    // `scroller` is read when the result lands, not a reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligible, client, key, filePath, oldPath, oldText, newText]);

  // The switch flipped in All changes: the tab follows.
  useEffect(() => choices?.subscribe((changed, on) => {
    if (changed !== key) return;
    setState((previous) => (previous && previous.key === key && 'result' in previous && previous.on !== on ? { ...previous, on } : previous));
  }), [choices, key]);

  const landed = current && 'result' in current ? current : null;
  const on = landed?.on === true;
  const onToggle = useCallback(() => {
    if (!landed) return;
    const next = !landed.on;
    setState((previous) => (previous && previous.key === landed.key && 'result' in previous ? { ...previous, on: next } : previous));
    choicesRef.current?.set(landed.key, next);
  }, [landed]);

  // Same object while the same folds are open, so Pierre is handed a new diff only when the drawing changes.
  const openRef = useRef<{ source: FileDiffMetadata; diff: FileDiffMetadata } | null>(null);
  const fileDiff = useMemo(() => {
    if (!eligible || !landed || !on) return plain;
    const next = openHeldFolds(landed.drawn, held, key);
    const last = openRef.current;
    if (last && last.source === landed.drawn && last.diff.cacheKey === next.cacheKey) return last.diff;
    openRef.current = { source: landed.drawn, diff: next };
    return next;
  }, [eligible, landed, on, plain, held, key]);

  const semantic = useMemo((): SemanticFileSwitch | undefined => {
    if (!eligible || !current) return undefined;
    if (!landed) return { state: { status: 'working' }, onToggle: () => {} };
    return { state: { status: on ? 'semantic' : 'off', summary: landed.result.summary }, onToggle };
  }, [eligible, current, landed, on, onToggle]);

  return { fileDiff, semantic };
}
