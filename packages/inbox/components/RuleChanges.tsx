import { useState } from 'react';
import { INBOX_AGENT_LABELS, INBOX_PROMPT_HOSTS, type InboxPromptsSettings, type InboxRuleChange } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { ruleLinesOf } from '../agentRules';
import { whenTime } from '../format';
import { Icon } from '../icons';

type Rules = NonNullable<InboxPromptsSettings['rules']>;

const agentLabel = (host: string | null) => (host && (INBOX_AGENT_LABELS as Record<string, string>)[host]) || 'An agent';

/**
 * The rules an agent took out or reworded (server inbox-rules-changes.ts), here or on a linked computer, under the
 * rules in Settings → Prompts: the words before, who changed them and when, Put back (exactly those words, where they
 * were) and a close that lets the change stand. One that is as it was again (put back, or the words typed again) is
 * not listed. Nothing shows when there is none.
 */
export function RuleChanges({ rules, onPrompts }: { rules: Rules; onPrompts?: (next: InboxPromptsSettings) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const held = new Set([rules.shared, ...INBOX_PROMPT_HOSTS.map((host) => rules.runtimes[host])].flatMap((text) => ruleLinesOf(text).map((rule) => rule.trimEnd())));
  const open = (rules.changes ?? []).filter((change) => !change.back && !change.kept && !(held.has(change.before) && (change.after === null || !held.has(change.after)))).reverse();
  if (open.length === 0) return null;
  const settle = async (change: InboxRuleChange, how: 'put_back' | 'keep_change') => {
    setBusy(change.id);
    setError(null);
    try {
      onPrompts?.((await inboxApi.savePrompts({ inbox: how === 'put_back' ? { put_back: change.id } : { keep_change: change.id } })).prompts);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The rules were not saved.');
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="pm-osec ar-changes" data-rule-changes="">
      <h3>Changed by agents</h3>
      <ul className="ar-rules">
        {open.map((change) => (
          <li className="ar-rule" key={change.id} data-rule-change={change.after === null ? 'removed' : 'reworded'}>
            <span className="ar-rule-t">
              <span className="ar-was">{change.before}</span>
              <span className="ar-how">
                {agentLabel(change.host)} {change.after === null ? 'removed this' : <>changed this to “{change.after}”</>} · {whenTime(change.at)}
              </span>
            </span>
            <button type="button" className="ib-btn ib-sm ar-back" disabled={busy !== null} onClick={() => void settle(change, 'put_back')} data-rule-put-back="">
              Put back
            </button>
            <button type="button" className="ar-rule-x" disabled={busy !== null} onClick={() => void settle(change, 'keep_change')} aria-label="Let the change stand" title="Let the change stand" data-rule-keep="">
              <Icon name="x" size={13} />
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p className="pm-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
