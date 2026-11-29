/**
 * Inline SVG icons and botanical Growth canopy glyphs for Topic Tree.
 * Pure React SVG elements using `currentColor` and `aria-hidden="true"` — zero `innerHTML`.
 */

import type { GrowthMarkKind, TopicMessageStatus, TopicTimelineKind } from './model';

export type TopicIconName =
  | 'tree'
  | 'question'
  | 'replace'
  | 'message'
  | 'chevron'
  | 'back'
  | 'check'
  | 'attachment'
  | 'timeline'
  | 'close'
  | 'download'
  | 'image'
  | 'code'
  | 'link'
  | 'eye'
  | 'fruit'
  | 'pause'
  | 'pruned'
  | 'beaker';

export function TopicIcon({ name, small = false, className = '' }: { name: TopicIconName; small?: boolean; className?: string }) {
  const classes = ['ib-tt-icon', small ? 'ib-tt-icon-sm' : '', name === 'chevron' ? 'ib-tt-chevron' : '', className].filter(Boolean).join(' ');
  return (
    <svg viewBox="0 0 24 24" className={classes} aria-hidden="true" focusable="false">
      {name === 'tree' && (
        <>
          <rect x="3" y="3" width="5" height="5" rx="1" />
          <path d="M5.5 8v10h9m-9-6h9" />
          <rect x="14.5" y="9.5" width="6" height="5" rx="1" />
          <rect x="14.5" y="15.5" width="6" height="5" rx="1" />
        </>
      )}
      {name === 'question' && (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M9.7 9a2.4 2.4 0 0 1 4.7.6c0 1.7-2.4 2.2-2.4 3.8m0 3h.01" />
        </>
      )}
      {name === 'replace' && <path d="M4 8h12l-3-3m3 3-3 3m7 5H8l3 3m-3-3 3-3" />}
      {name === 'message' && <path d="M20 14a3 3 0 0 1-3 3h-6l-5 3v-3a2 2 0 0 1-2-2V7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3zM8 9h8m-8 4h5" />}
      {name === 'chevron' && <path d="m9 6 6 6-6 6" />}
      {name === 'back' && <path d="M19 12H5m5 5-5-5 5-5" />}
      {name === 'check' && <path d="m5 12 4 4L19 6" />}
      {name === 'attachment' && <path d="M8 12 14 6a3 3 0 0 1 4 4l-8 8a4 4 0 0 1-6-6l8-8m-5 10 7-7" />}
      {name === 'timeline' && (
        <>
          <path d="M7 4v16m0-13h13m-13 5h10m-10 5h13" />
          <circle cx="7" cy="7" r="1.3" />
          <circle cx="7" cy="12" r="1.3" />
          <circle cx="7" cy="17" r="1.3" />
        </>
      )}
      {name === 'close' && <path d="m6 6 12 12M18 6 6 18" />}
      {name === 'download' && <path d="M12 3v12m-5-4 5 5 5-5M4 17v3h16v-3" />}
      {name === 'image' && (
        <>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <circle cx="8.5" cy="10" r="1.5" />
          <path d="m21 16-5-5-6 6-3-3-4 4" />
        </>
      )}
      {name === 'code' && <path d="m8 8-4 4 4 4m8-8 4 4-4 4m-2-10-4 12" />}
      {name === 'link' && (
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      )}
      {name === 'eye' && (
        <>
          <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      )}
      {name === 'fruit' && (
        <path d="M12 9c-7-3.9-11.3 4.8-5.5 10.1 2.4 2.2 4.5.4 5.5.4s3.1 1.8 5.5-.4C23.3 13.8 19 5.1 12 9Zm0 0c0-3.2 1.7-5.6 4.5-6.1M12 7C8.7 7 7.4 5.8 7 3.8c2.5-.1 4.4 1 5 3.2Z" />
      )}
      {name === 'pause' && (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M10 8v8m4-8v8" />
        </>
      )}
      {name === 'pruned' && <path d="M4 19c4.7-.6 8.5-4.3 10.5-9.6M9 17l-.5-5.4m3.9 1.6 4.8.3M12.7 8.6l4.7 1.9m1.2-6.1 1.7-2.1M20 8l2.6.3" />}
      {name === 'beaker' && <path d="M9 4h6m-5 0v6l-5 8a1 1 0 0 0 1 2h12a1 1 0 0 0 1-2l-5-8V4m-6 11h8" />}
    </svg>
  );
}

export function statusIconName(status: TopicMessageStatus): TopicIconName {
  if (status === 'open') return 'question';
  if (status === 'replaced') return 'replace';
  if (status === 'answered' || status === 'picked') return 'check';
  return 'message';
}

export function timelineKindIconName(kind: TopicTimelineKind): TopicIconName {
  if (kind === 'Question') return 'question';
  if (kind === 'Answer') return 'check';
  if (kind === 'Replacement') return 'replace';
  if (kind === 'Artifact') return 'attachment';
  return 'message';
}

export function CanopyShape({ mark }: { mark: GrowthMarkKind }) {
  const cls = `ib-tt-canopy-shape ib-tt-shape-${mark}`;
  if (mark === 'blossom') {
    const clusters: readonly [number, number, number][] = [
      [22, 18, 5.1],
      [10, 31, 3.2],
      [35, 32, 3.4],
    ];
    return (
      <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false">
        {clusters.map(([x, y, r], ci) => (
          <g key={ci}>
            {[0, 72, 144, 216, 288].map((angle) => (
              <ellipse
                key={angle}
                cx={x}
                cy={y - r * 1.26}
                rx={r * 0.8}
                ry={r}
                transform={`rotate(${angle} ${x} ${y})`}
                fill="var(--ib-tt-blossom-fill)"
                stroke="currentColor"
                strokeWidth="1.15"
              />
            ))}
            <circle cx={x} cy={y} r={r * 0.54} fill="currentColor" />
          </g>
        ))}
      </svg>
    );
  }
  if (mark === 'fruit') {
    return (
      <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false">
        <path d="M23 17 Q22 7 34 8 M24 13 Q12 16 12 6 Q23 5 24 13" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="M24 19 C13 13 4 25 13 38 Q18 44 24 41 Q31 44 36 38 C44 26 36 13 24 19Z" fill="var(--ib-tt-fruit-fill)" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    );
  }
  if (mark === 'bud') {
    return (
      <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false">
        <path
          d="M23 37v-9 M23 31 Q30 25 34 27 M23 28 C11 28 10 17 16 12 L22 7 L29 12 C36 18 33 27 23 28Z"
          fill="var(--ib-tt-blossom-fill)"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path d="M16 15 Q19 21 23 25 Q29 19 29 14" fill="none" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (mark === 'leaf') {
    return (
      <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false">
        <path d="M9 32 Q6 16 37 9 Q37 34 14 35Z" fill="var(--ib-tt-replaced-bg)" stroke="currentColor" strokeWidth="2" />
        <path d="M9 38L31 15 M17 30l1-8m5 3 8-2" fill="none" stroke="currentColor" strokeWidth="1.7" />
      </svg>
    );
  }
  if (mark === 'plain') {
    return (
      <svg viewBox="0 0 48 48" className={cls} aria-hidden="true" focusable="false">
        <circle cx="24" cy="24" r="10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.35" />
        <circle cx="24" cy="24" r="6.2" fill="var(--card)" stroke="currentColor" strokeWidth="1.8" />
      </svg>
    );
  }
  if (mark === 'root') {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M7 5v14M7 9h6M7 16h6" />
        <rect x="4.5" y="3.5" width="5" height="3.5" rx="1" />
        <rect x="13" y="7" width="6.5" height="4" rx="1" />
        <rect x="13" y="14" width="6.5" height="4" rx="1" />
      </svg>
    );
  }
  if (mark === 'pause') {
    return (
      <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="9" />
        <path d="M10 8v8m4-8v8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 19c4.7-.6 8.5-4.3 10.5-9.6M9 17l-.5-5.4m3.9 1.6 4.8.3M12.7 8.6l4.7 1.9m1.2-6.1 1.7-2.1M20 8l2.6.3" />
    </svg>
  );
}
