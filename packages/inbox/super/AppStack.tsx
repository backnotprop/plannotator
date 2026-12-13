/**
 * The apps a super thread is focused on, as one overlapping stack (owner: "stacked on each other like staggered";
 * "hovering over them can spread them out a little"). The source's mark leads and sits on top; each mark after it
 * hides under the one before, with a cut ring that shows whatever is behind (super.css `.sp-stk`), so it reads on any
 * surface. `line`: the thread's top line, up to `max` marks then "+N", spread on hover or focus. `tile`: a sidebar
 * row's icon box, a diagonal pair.
 */
import type { CSSProperties } from 'react';
import { SuperMark, type SuperMarkOf } from './rowLook';

export type StackMark = SuperMarkOf & { key: string; name: string };

export function AppStack({ marks, kind, id }: { marks: readonly StackMark[]; kind: 'line' | 'tile'; id?: string }) {
  const max = kind === 'line' ? 4 : 2;
  const shown = marks.slice(0, max);
  const rest = marks.slice(max);
  const size = kind === 'line' ? 16 : 12;
  const at = (i: number) => ({ '--i': i, zIndex: shown.length - i }) as CSSProperties;
  return (
    <span id={id} className={`sp-stk sp-stk-${kind}`} style={{ '--n': shown.length - 1 } as CSSProperties} data-super-stack={marks.length}>
      {shown.map((m, i) => (
        <span key={m.key} className={i ? 'sp-stk-i sp-stk-cut' : 'sp-stk-i'} role="img" aria-label={m.name} style={at(i)}>
          <SuperMark source={m.source} icon={m.icon} toolkit={m.toolkit} name={m.name} logo={m.logo} size={size} />
        </span>
      ))}
      {kind === 'line' && rest.length > 0 && (
        <span className="sp-stk-more" style={at(shown.length - 1)}>
          <span aria-hidden="true">+{rest.length}</span>
          <span className="ib-sr">{rest.map((m) => m.name).join(', ')}</span>
        </span>
      )}
    </span>
  );
}

/** The stack's marks: the source's, then the focus apps that are not the source's own app. */
export function stackMarks(lead: StackMark, apps: readonly { toolkit: string; toolkit_name?: string }[]): StackMark[] {
  return [lead, ...apps.filter((a) => a.toolkit !== lead.toolkit).map((a) => ({ key: a.toolkit, toolkit: a.toolkit, name: a.toolkit_name ?? a.toolkit }))];
}
