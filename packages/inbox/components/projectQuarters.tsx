/** A project's own mark while it has no logo: four pieces, their shapes and colour from its name alone, so it is the same on every computer. */
import { projectSeed } from '../agents/projectFace';

const HUES = [22, 70, 135, 185, 250, 305, 350];
const R = 7;
const PIECES = [
  (x: number, y: number) => `M${x} ${y}h${R}v${R}h-${R}z`,
  (x: number, y: number) => `M${x} ${y}h${R}a${R} ${R} 0 0 1-${R} ${R}z`,
  (x: number, y: number) => `M${x + R} ${y}v${R}a${R} ${R} 0 0 1-${R}-${R}z`,
  (x: number, y: number) => `M${x + R} ${y + R}h-${R}a${R} ${R} 0 0 1 ${R}-${R}z`,
  (x: number, y: number) => `M${x} ${y + R}v-${R}a${R} ${R} 0 0 1 ${R} ${R}z`,
  (x: number, y: number) => `M${x + 3.5} ${y + 0.4}a3.1 3.1 0 1 1 0 6.2a3.1 3.1 0 0 1 0-6.2z`,
];
const CELLS = [[1, 1], [8, 1], [1, 8], [8, 8]] as const;

interface Quarters {
  hue: number;
  strong: string;
  soft: string;
}

export function quartersOf(seed: string): Quarters {
  let hash = 0x811c9dc5;
  for (const char of seed) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  const pick = (n: number, of: number) => {
    let x = (hash ^ Math.imul(n + 1, 0x9e3779b9)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 0x45d9f3b) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) % of;
  };
  const softAt = pick(9, CELLS.length);
  const pieces = CELLS.map(([x, y], i) => PIECES[pick(i + 2, PIECES.length)]!(x, y));
  return { hue: HUES[pick(0, HUES.length)]!, strong: pieces.filter((_, i) => i !== softAt).join(''), soft: pieces[softAt]! };
}

const kept = new Map<string, Quarters>();

export function ProjectQuarters({ name }: { name: string }) {
  let art = kept.get(name);
  if (!art) {
    if (kept.size > 500) kept.clear();
    kept.set(name, (art = quartersOf(projectSeed(name))));
  }
  return (
    <svg className="ib-pq" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={art.strong} style={{ fill: `oklch(var(--pq-l, 0.73) 0.075 ${art.hue})` }} />
      <path d={art.soft} style={{ fill: `oklch(var(--pq-l-soft, 0.5) 0.06 ${art.hue})` }} />
    </svg>
  );
}
