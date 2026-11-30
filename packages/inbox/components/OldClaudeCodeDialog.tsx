import type { ReactNode } from 'react';
import { OLD_CLAUDE_CODE_WORDS } from '../oldClaudeCode';
import { pageHeading } from './CodeReviewOffer';
import { Modal } from './Updates';

export interface OldClaudeCodeDialogProps {
  /** The line (oldClaudeCodeLine). */
  line: string;
  /** Got it, Escape and a click outside: every way out is final (the claim already stamped it). */
  onClose: () => void;
  /**
   * Buttons before Got it, on the left of the row (`ib-btn ib-ghost ib-left`, or `ib-btn ib-pri` for a main one, which
   * moves Got it to a ghost button). None today: what they do is not decided yet. Got it keeps the first focus.
   */
  actions?: ReactNode;
}

/**
 * The one-time "Update Claude Code to use the Inbox" dialog (the owner's option A, 2026-11-30): the product's Modal,
 * a title, one line and Got it. Focus moves in (Got it) and goes back on close; Escape closes it; Tab stays inside.
 */
export function OldClaudeCodeDialog({ line, onClose, actions }: OldClaudeCodeDialogProps) {
  return (
    <Modal labelledBy="ib-occ-title" describedBy="ib-occ-desc" testId="old-claude-code" onClose={onClose} ownKeys initialFocus="[data-old-claude-code-close]" fallbackFocus={pageHeading}>
      <h2 id="ib-occ-title">{OLD_CLAUDE_CODE_WORDS.title}</h2>
      <p className="ib-sum" id="ib-occ-desc">
        {line}
      </p>
      <div className="ib-acts-row">
        {actions}
        <button type="button" className={actions ? 'ib-btn ib-ghost' : 'ib-btn ib-pri'} data-old-claude-code-close="" onClick={onClose}>
          {OLD_CLAUDE_CODE_WORDS.close}
        </button>
      </div>
    </Modal>
  );
}
