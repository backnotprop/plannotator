/** A project's mark while it has no logo: two letters and a colour from its name alone, so it is the same on every computer. */
import type { CSSProperties } from 'react';
import { projectSeed } from '../agents/projectFace';
import { projectLetters } from '../letterMarks';

/** Lightness, chroma and hue on a light and on a dark page. */
const COLOURS = [
  ['0.446 0.03 256.8', '0.707 0.022 261.3'],
  ['0.577 0.245 27.3', '0.704 0.191 22.2'],
  ['0.646 0.222 41.1', '0.75 0.183 55.9'],
  ['0.666 0.179 58.3', '0.828 0.189 84.4'],
  ['0.681 0.162 75.8', '0.852 0.199 91.9'],
  ['0.648 0.2 131.7', '0.841 0.238 128.9'],
  ['0.627 0.194 149.2', '0.792 0.209 151.7'],
  ['0.596 0.145 163.2', '0.765 0.177 163.2'],
  ['0.6 0.118 184.7', '0.777 0.152 181.9'],
  ['0.609 0.126 221.7', '0.789 0.154 211.5'],
  ['0.588 0.158 242', '0.746 0.16 232.7'],
  ['0.546 0.245 262.9', '0.707 0.165 254.6'],
  ['0.511 0.262 277', '0.673 0.182 276.9'],
  ['0.541 0.281 293', '0.702 0.183 293.5'],
  ['0.558 0.288 302.3', '0.714 0.203 305.5'],
  ['0.591 0.293 322.9', '0.74 0.238 322.2'],
  ['0.592 0.249 0.6', '0.718 0.202 349.8'],
  ['0.586 0.253 17.6', '0.712 0.194 13.4'],
] as const;

interface Initials {
  text: string;
  two: boolean;
  colours: CSSProperties;
}

export function initialsOf(name: string): Initials {
  let at = 0;
  for (const char of projectSeed(name)) at = (at * 31 + char.codePointAt(0)!) % COLOURS.length;
  const [light, dark] = COLOURS[at]!;
  const letters = projectLetters(name);
  return {
    text: letters.text || '·',
    two: letters.count === 2,
    colours: { '--pq-light': `oklch(${light})`, '--pq-dark': `oklch(${dark})` } as CSSProperties,
  };
}

const kept = new Map<string, Initials>();

export function ProjectInitials({ name }: { name: string }) {
  let mark = kept.get(name);
  if (!mark) {
    if (kept.size > 500) kept.clear();
    kept.set(name, (mark = initialsOf(name)));
  }
  return (
    <svg className="ib-pq" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={mark.colours}>
      <text x="8" y={mark.two ? 10.8 : 11.6} {...(mark.two ? { textLength: 12, lengthAdjust: 'spacingAndGlyphs' as const } : { 'data-one': '' })}>
        {mark.text}
      </text>
    </svg>
  );
}
