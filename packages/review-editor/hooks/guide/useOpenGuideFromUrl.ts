import { useEffect, useRef, useState } from 'react';

/**
 * `?guide=<id>` in the page URL (`plannotator review --guide <id>`, the
 * `plannotator` tool's `options.guide`): open that saved guide once, as a
 * click on it in the Agents panel would (`saved:<id>`). The review server
 * checked the id at start (packages/shared/review-guide-open.ts), so nothing
 * is fetched here.
 *
 * Waits for `ready` (the first diff has loaded): the review-context switch
 * that sets the PR and worktree clears an open saved guide, and it must run
 * before this, not after. The query of the first render decides.
 */
export function useOpenGuideFromUrl(ready: boolean, openGuide: (jobId: string) => void, search: string): void {
  const [id] = useState(() => new URLSearchParams(search).get('guide')?.trim() || null);
  const openRef = useRef(openGuide);
  openRef.current = openGuide;
  const opened = useRef(false);
  useEffect(() => {
    if (!ready || !id || opened.current) return;
    opened.current = true;
    openRef.current(`saved:${id}`);
  }, [ready, id]);
}
