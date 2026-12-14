/**
 * A rule an agent saved from the person's words or from how they keep deciding (`add_rule` with no card's tick; core
 * `InboxRuleAdded`), under the message it came from: the same "Added to your rules · Undo" and the rule's one line as
 * a question card's "Don't ask again" (DontAsk.tsx), with its look (dontAsk.css). Undo takes the line out again (or
 * back to the one it replaced) on the machine that owns the message.
 */
import { useState } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { messageUrl } from '../inboxUrl';

export function RuleAdded({ message, live }: { message: InboxMessageWire; live: boolean }) {
  const [undone, setUndone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const added = message.rule_added;
  if (!added || undone) return null;
  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(messageUrl(message.id, '/rule-added'), { undo: true });
      setUndone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1.5" data-rule-added="">
      <span className="ib-da-added">
        Added to your rules
        {live && (
          <>
            {' ·'}
            <button type="button" className="ib-da-b ib-da-undo" disabled={busy} onClick={() => void undo()}>
              Undo
            </button>
          </>
        )}
      </span>
      <button type="button" className="ib-da-rule" aria-expanded={open} data-open={open || undefined} onClick={() => setOpen(!open)}>
        {added.text}
      </button>
      {error && (
        <p className="ib-da-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
