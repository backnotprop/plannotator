/**
 * Syntax highlighting, made ready in idle time after the window's first paint
 * (#2593). The window's scripts are code-split (build/pack-inbox.ts): Pierre's
 * shared highlighter, its themes and each grammar are chunks the Inbox serves.
 * A thread read waits for its fences' grammars before it draws
 * (threadDrawReady.ts), so no fence paints plain; this keeps that wait short
 * and keeps a light/dark switch from painting the fences on screen plain.
 * In its turn after the first list read (the window's warm-up queue, warmQueue.ts) it attaches one small grammar (JSON) in the palette's
 * light and dark fence themes, which brings the highlighter and both themes; a
 * thread with code in another language then waits only for its own grammar,
 * and a switch finds its theme already in. It runs again when the palette
 * changes, keeps the theme threadDrawReady attaches grammars in, and draws
 * nothing.
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useTheme } from '@plannotator/ui/components/ThemeProvider';
import { useFenceTheme } from '@plannotator/ui/hooks/useFenceTheme';
import { ensureHighlight } from '@plannotator/ui/utils/codeHighlight';
import { resolveFenceTheme, resolveSyntaxTheme } from '@plannotator/ui/utils/syntaxTheme';
import { setDiffThemes, setThreadFenceTheme } from '../threadDrawReady';
import { useWarmTurn } from '../warmTurn';

/** The grammar attached with the themes: small, and common in agents' messages. */
const WARM_LANG = 'json';

export function WarmCodeHighlight() {
  const theme = useFenceTheme();
  const { colorTheme, resolvedMode } = useTheme();
  const mode = resolvedMode ?? 'dark';
  // On commit, before any read can land (a read is a fetch away): the themes the next read waits in. A render
  // React drops never reaches here, so it cannot leave a theme that was never on screen.
  useLayoutEffect(() => {
    setThreadFenceTheme(theme);
    setDiffThemes(resolveSyntaxTheme(colorTheme, mode));
  }, [theme, colorTheme, mode]);
  // Its turn in the window's queue (warmQueue.ts, last): the queue already waited for an idle moment, so the first
  // warm goes at once and ends the turn when all three are in; a palette change later waits for one itself.
  const turn = useWarmTurn('highlight');
  const warmed = useRef(false);
  useEffect(() => {
    if (!turn.go) return;
    const run = () => {
      warmed.current = true;
      // The theme on screen first: the one the next thread draws in.
      void ensureHighlight(WARM_LANG, theme)
        .then(() => Promise.all((['light', 'dark'] as const).map((each) => ensureHighlight(WARM_LANG, resolveFenceTheme(colorTheme, each)))))
        .catch(() => {})
        .finally(turn.done);
    };
    if (!warmed.current) return run();
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(run, { timeout: 2000 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(run, 500);
    return () => clearTimeout(id);
  }, [theme, colorTheme, turn.go, turn.done]);
  return null;
}
