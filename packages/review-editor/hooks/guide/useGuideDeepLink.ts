import { useEffect, useRef, useState } from 'react';

/**
 * `?guide=<saved guide id>` in the page URL (`plannotator review --guide <id>`) opens that saved guide once, on load,
 * as a click on it in the Agents panel would (`saved:<id>`). Only a guide `GET /api/guides` lists for this review is
 * opened; an unknown id leaves the page as it is.
 */
export function useGuideDeepLink(search: string, openGuide: (jobId: string) => void): void {
  const openRef = useRef(openGuide);
  openRef.current = openGuide;
  // Read once: the query of the first render (the page load) decides.
  const [id] = useState(() => new URLSearchParams(search).get('guide'));
  useEffect(() => {
    if (!id) return;
    let alive = true;
    fetch('/api/guides')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (alive && Array.isArray(data) && data.some((entry: { id?: unknown }) => entry?.id === id)) openRef.current(`saved:${id}`);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id]);
}
