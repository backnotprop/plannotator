import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { FileDiffMetadata } from '@pierre/diffs';
import { useConfigValue } from '@plannotator/ui/config';
import type { DiffFileStatus } from '../types';
import type { ReviewFileContents } from '../hooks/useFileContents';
import type { SemDiffClient, SemDiffResult } from '../semDiff/semDiffClient';
import { semanticChoiceKey, type SemanticChoices } from '../semDiff/semanticChoices';
import { openHeldFolds, semanticFileDiff, type HeldRange } from '../semDiff/semanticDrawing';
import { guardSemanticDrawing } from '../semDiff/guardSemanticDrawing';
import type { SemanticFileSwitch } from './SemanticFileBadge';
import { hashString } from '../utils/hashString';
import { joinReading } from '../utils/readingEngaged';
import { holdScrollLength, type LengthHold } from '../utils/holdScrollLength';

type Landed = { key: string; result: SemDiffResult; drawn: FileDiffMetadata; on: boolean; oldText: string; newText: string };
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
  /** The diff's own content inside the scroller (`[data-diff-content]`): a flip's length hold pads it. */
  content: RefObject<HTMLElement | null>;
  /** Old-side lines a comment, note, AI marker or the selection sits on: a moved block holding one draws open. */
  held: readonly HeldRange[];
  /** The tab shows Current or Original, not the diff: the engine is not asked until the diff is back. */
  paused?: boolean;
}

/**
 * A file's own tab draws its semantic result as All changes does (`semanticFileDiff`), with the
 * same "Show in the diff" switch, shared with All changes through `choices`. The late-result rule
 * holds here too: a result that lands before the person has engaged with the tab is drawn; one
 * that lands after is offered off in the chip. Nothing at all without a client, with "Show moved &
 * renamed code" off, for a file the engine does not read, an added or deleted file, or without
 * whole texts that fit the patch (a static patch review): the plain diff, as before.
 */
export function useSingleFileSemantic({ client, choices, filePath, oldPath, status, patch, fileContents, plain, scroller, content, held, paused = false }: Options): {
  fileDiff: FileDiffMetadata;
  semantic: SemanticFileSwitch | undefined;
  /** Pierre's `onPostRender` for the tab's FileDiff: guards the fork instance's semantic drawing. Stable. */
  onPostRender: (node: HTMLElement, instance: object, phase: string) => void;
} {
  const enabled = useConfigValue('diffSemantic');
  const key = semanticChoiceKey(filePath, patch);
  const texts = fileContents?.forPath === filePath && fileContents.old != null && fileContents.new != null ? fileContents : null;
  const eligible = !!client && enabled && (status === 'modified' || status === 'renamed') && !plain.isPartial && texts != null && client.supports(filePath);
  const [state, setState] = useState<TabSemantic | null>(null);
  const current = state?.key === key ? state : null;

  // Engaged: a wheel, touch, key, press or focus in a comment box since the diff was drawn (the
  // file opened, or the tab back on Diff from Current or Original), or the tab scrolled.
  const engagedRef = useRef(false);
  const readingRef = useRef<ReturnType<typeof joinReading> | null>(null);
  useEffect(() => {
    engagedRef.current = false;
    if (paused) return;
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
  }, [scroller, key, paused]);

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
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    // Not drawn semantically at all (the setting switched off, Current or Original shown or not): nothing kept.
    if (!eligible || oldText == null || newText == null || !client) {
      setState(null);
      return;
    }
    // Current or Original shown: nothing is asked, and what has landed is kept for the diff's return.
    if (paused) return;
    const kept = stateRef.current;
    if (kept && 'result' in kept && kept.key === key && kept.oldText === oldText && kept.newText === newText) {
      // "Show moved & renamed code" switched on since it landed: drawn as the setting asks, unless chosen since.
      if (askedRef.current) {
        askedRef.current = false;
        const on = choicesRef.current?.get(key) ?? true;
        if (on !== kept.on) setState({ ...kept, on });
      }
      return;
    }
    const controller = new AbortController();
    setState({ key, phase: 'working' });
    void client.diff(filePath, oldText, newText, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      // Asked for by switching the setting on: this answer is the one asked for, drawn or not.
      const asked = askedRef.current;
      askedRef.current = false;
      const drawn = result
        ? semanticFileDiff(result, { path: filePath, oldPath }, oldText, newText, `${filePath}#semantic#${hashString(patch)}#${hashString(result.patch)}`)
        : null;
      if (!result || !drawn) {
        setState(null);
        return;
      }
      const choice = choicesRef.current?.get(key);
      const engaged = engagedRef.current || readingRef.current?.engaged() === true || (scroller?.scrollTop ?? 0) > 0;
      const on = choice ?? (asked || !engaged);
      setState({ key, result, drawn, on, oldText, newText });
    });
    return () => controller.abort();
    // `scroller` is read when the result lands, not a reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, eligible, client, key, filePath, oldPath, oldText, newText]);

  // A flip keeps the person's place as All changes' does: near the end of the file, the
  // drawing that comes out shorter does not pull the scroll up to the new end.
  const lengthRef = useRef<LengthHold | null>(null);
  const holdPlace = useCallback(() => {
    // The diff's own content is padded, never whatever comes first in the (native) scroller: a file
    // comment's banner, a notice or a card can sit above the diff, and come and go during a hold.
    holdScrollLength(lengthRef, content.current, scroller, scroller?.scrollHeight ?? 0);
  }, [scroller, content]);
  useEffect(() => () => void lengthRef.current?.(), [scroller, key]);

  // The switch flipped in All changes: the tab follows.
  useEffect(() => choices?.subscribe((changed, on) => {
    if (changed !== key) return;
    const previous = stateRef.current;
    if (!previous || previous.key !== key || !('result' in previous) || previous.on === on) return;
    holdPlace();
    setState({ ...previous, on });
  }), [choices, key, holdPlace]);

  // The fork threw while drawing this file's semantic diff (guardSemanticDrawing, as in All changes):
  // said once in the console, the tab draws its plain diff (the chip as a result not shown in the
  // diff), and that drawing (path, patch, engine's patch: its cache key) is not tried again. Never
  // written into the shared choices: All changes guards its own drawing and falls back by itself.
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const failedRef = useRef(new Set<string>());
  const landed = current && 'result' in current ? current : null;
  const undrawable = landed != null && failed.has(landed.drawn.cacheKey ?? '');
  const on = landed?.on === true && !undrawable;
  // What Pierre is handed now, semantic: a throw is about this drawing.
  const drawingRef = useRef<FileDiffMetadata | null>(null);
  drawingRef.current = eligible && landed && on ? landed.drawn : null;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const instanceRef = useRef<object | null>(null);
  const drawFailed = useCallback((instance: object, error: unknown) => {
    const drawing = drawingRef.current;
    const failure = drawing?.cacheKey ?? '';
    if (instance !== instanceRef.current || !drawing || failedRef.current.has(failure)) return;
    failedRef.current.add(failure);
    console.warn(`Semantic diff of ${filePathRef.current} could not be drawn; showing its plain diff: ${error instanceof Error ? error.message : String(error)}`);
    queueMicrotask(() => setFailed(new Set(failedRef.current)));
  }, []);
  // The tab's FileDiff (the fork's React wrapper keeps its instance to itself) hands it over after
  // every render, its first plain one included, so it is guarded before a semantic diff reaches it.
  const onPostRender = useCallback((_node: HTMLElement, instance: object, phase: string) => {
    if (phase === 'unmount') {
      if (instanceRef.current === instance) instanceRef.current = null;
      return;
    }
    instanceRef.current = instance;
    guardSemanticDrawing(instance, drawFailed);
  }, [drawFailed]);

  const onToggle = useCallback(() => {
    if (!landed) return;
    const next = !on;
    holdPlace();
    setState((previous) => (previous && previous.key === landed.key && 'result' in previous ? { ...previous, on: next } : previous));
    choicesRef.current?.set(landed.key, next);
  }, [landed, on, holdPlace]);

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

  return { fileDiff, semantic, onPostRender };
}
