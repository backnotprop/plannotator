import type { CSSProperties } from 'react';
import type { InboxCardColumn } from '@plannotator/core/inbox-types';

/**
 * A lane's dot: the shape of the built-in column it follows (open ring for Backlog and Todo, solid for the rest), and
 * the lane's own colour when the person gave it one.
 */
export function LaneDot({ column, color }: { column: InboxCardColumn; color: string | null }) {
  return <span className="ib-lane-dot" data-col={column} data-color={color ? '' : undefined} style={color ? ({ '--ib-lane-color': color } as CSSProperties) : undefined} aria-hidden="true" />;
}
