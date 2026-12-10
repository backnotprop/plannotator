import { useId } from 'react';
import { GOGGLES_FRAME, GOGGLES_LENSES, GOGGLES_MOUTH } from '@plannotator/ui/components/agentFace/goggles';
import './assistant.css';

/**
 * The Inbox assistant's mark: the Plannotator goggles (the Agents heading's GogglesMark), its lenses shaded so it stands
 * apart from an ordinary agent's mark wherever it is a sender or a destination (New message's To, its Settings section,
 * the line on a thread it placed a message in). Theme colours only: the frame and mouth are the text's colour, the
 * lenses the theme's primary (the Inbox's violet) and secondary (its teal), the eyes the page's background.
 *
 * Three looks for the owner to pick from; one line picks it:
 *   A: violet lenses;  B: one lens violet, one teal;  C: mirrored lenses, violet into teal.
 */
export type AssistantMarkLook = 'A' | 'B' | 'C';
export const ASSISTANT_MARK_LOOK: AssistantMarkLook = 'A';

/** The frame's inner outline (its second subpath, in the frame's 2048 grid): both lens openings, filled as the lenses. */
const OPENINGS = GOGGLES_FRAME.slice(GOGGLES_FRAME.indexOf('M', 1));
const PRIMARY = { stopColor: 'var(--primary)' };
const SECONDARY = { stopColor: 'var(--secondary)' };

export function AssistantMark({ size = 16, look = ASSISTANT_MARK_LOOK }: { size?: number; look?: AssistantMarkLook }) {
  const id = `ib-amk-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const lens = look === 'A' ? 'var(--primary)' : `url(#${id})`;
  return (
    <svg className="ib-amk" data-assistant-mark={look} width={size} height={size} viewBox="142 141.6 740 740" aria-hidden="true" focusable="false">
      {look === 'B' && (
        // A hard stop at the bridge: the left lens violet, the right one teal.
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="418" y1="0" x2="1634" y2="0">
          <stop offset="0.5" style={PRIMARY} />
          <stop offset="0.5" style={SECONDARY} />
        </linearGradient>
      )}
      {look === 'C' && (
        // Mirrored: violet at the top left into teal at the bottom right, with a light band across, as a mirror lens.
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="418" y1="700" x2="1634" y2="1134">
          <stop offset="0" style={PRIMARY} />
          <stop offset="0.46" style={{ stopColor: 'color-mix(in oklch, var(--primary), var(--secondary))' }} />
          <stop offset="0.5" style={{ stopColor: 'color-mix(in oklch, var(--primary), var(--background) 55%)' }} />
          <stop offset="0.54" style={{ stopColor: 'color-mix(in oklch, var(--primary), var(--secondary))' }} />
          <stop offset="1" style={SECONDARY} />
        </linearGradient>
      )}
      <g transform="scale(0.5)">
        <path className="ib-amk-lens" d={OPENINGS} fill={lens} />
        <path className="ib-amk-frame" fillRule="evenodd" d={GOGGLES_FRAME} />
      </g>
      {GOGGLES_LENSES.map(([x, y, width, height]) => (
        <rect key={x} className="ib-amk-eye" x={x} y={y} width={width} height={height} />
      ))}
      <rect className="ib-amk-frame" x={GOGGLES_MOUTH[0]} y={GOGGLES_MOUTH[1]} width={GOGGLES_MOUTH[2]} height={GOGGLES_MOUTH[3]} />
    </svg>
  );
}
