import { createContext, type ComponentType, type ReactNode } from 'react';
import type { Block } from '../../types';

/**
 * A host's own tools on a fenced code block, beside its Copy (the Inbox's Run on an action item's command), and
 * anything it draws under the block. The host's component gets the block and draws it with `renderBlock(tools)`:
 * `null` tools draw the block exactly as without a frame. No provider (Plannotator's own pages): nothing changes.
 * On a touch screen the code keeps clear of the tools: tools wider than theme.css's `--code-corner` set their own on the `pre`.
 */
export interface CodeBlockFrameProps {
  block: Block;
  renderBlock: (tools: ReactNode) => ReactNode;
}

export const CodeBlockFrameContext = createContext<ComponentType<CodeBlockFrameProps> | null>(null);
