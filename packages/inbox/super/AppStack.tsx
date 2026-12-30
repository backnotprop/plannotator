/**
 * The apps a super thread is focused on, each on the same small tile, in a row that overlaps evenly; the source's
 * mark leads (owner's pick, "Even tiles"). Each tile after the first is cut where the one before sits (super.css
 * `.sp-stk`), so the ring is whatever surface is behind. More than `cap` apps: the last slot says "+N". `line`: the
 * thread's top line, spread on its button's hover or focus. `tile`: a sidebar row's icon.
 */
import { SuperMark, type SuperMarkOf } from './rowLook';
import { SUPER_WORDS as W } from './words';

export type StackMark = SuperMarkOf & { key: string; name: string };

const CAP = { line: 4, tile: 3 } as const;

/** The slots a stack of `count` marks takes: its tiles, and "+N" when they do not all fit. */
export const stackSlots = (count: number, kind: 'line' | 'tile'): number => Math.min(Math.max(count, 1), CAP[kind]);

export function AppStack({ marks, kind, id }: { marks: readonly StackMark[]; kind: 'line' | 'tile'; id?: string }) {
  const cap = CAP[kind];
  const shown = marks.length <= cap ? marks : marks.slice(0, cap - 1);
  const rest = marks.slice(shown.length);
  const glyph = kind === 'line' ? 12 : 9;
  return (
    <span id={id} className={`sp-stk sp-stk-${kind}`} data-super-stack={marks.length}>
      {shown.map((m, i) => (
        <span key={m.key} className={i ? 'sp-stk-t sp-stk-cut' : 'sp-stk-t'} role="img" aria-label={m.name}>
          <SuperMark source={m.source} icon={m.icon} toolkit={m.toolkit} name={m.name} logo={m.logo} size={glyph} />
        </span>
      ))}
      {rest.length > 0 && (
        <span className="sp-stk-t sp-stk-cut sp-stk-more" role="img" aria-label={W.stackMore(rest.map((m) => m.name))}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}

/** The stack's marks: the source's, then the focus apps that are not the source's own app. */
export function stackMarks(lead: StackMark, apps: readonly { toolkit: string; toolkit_name?: string }[]): StackMark[] {
  return [lead, ...apps.filter((a) => a.toolkit !== lead.toolkit).map((a) => ({ key: a.toolkit, toolkit: a.toolkit, name: a.toolkit_name ?? a.toolkit }))];
}
