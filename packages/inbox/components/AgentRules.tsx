import { useEffect, useId, useRef, useState } from 'react';
import { INBOX_AGENT_LABELS, INBOX_PROMPT_HOSTS, type InboxMcpTier, type InboxPromptHost, type InboxPromptsChange, type InboxPromptsSettings, type InboxRulesUnsent } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { ruleLinesOf, rulesWithLanded, takeRulesEditorWish } from '../agentRules';
import { HostMark, Icon } from '../icons';
import { settingsHash } from '../settingsRoute';
import { usePhone } from '../phone';
import { Modal } from './Updates';
import { rulesEvents } from '../coordinator/coordinatorEvents';

type Rules = NonNullable<InboxPromptsSettings['rules']>;
type Slot = 'shared' | InboxPromptHost;

const AGENT_NAME: Record<InboxPromptHost, string> = { 'claude-code': 'Claude Code', pi: 'Pi', opencode: 'OpenCode' };
const SLOTS: Slot[] = ['shared', ...INBOX_PROMPT_HOSTS];
const slotName = (slot: Slot) => (slot === 'shared' ? 'All agents' : AGENT_NAME[slot]);

export function AgentRulesSection({
  rules,
  onPrompts,
}: {
  rules: Rules;
  onPrompts?: (next: InboxPromptsSettings) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState<Slot | null>(null);
  const textOf = (slot: Slot) => (slot === 'shared' ? rules.shared : rules.runtimes[slot]);
  const set = SLOTS.filter((slot) => textOf(slot) !== null);
  useEffect(() => {
    if (takeRulesEditorWish()) setEditing('shared');
  }, []);
  // The rules changed elsewhere (an agent's add_rule, another tab, a linked computer: `event: rules`): the list follows.
  const told = useRef(onPrompts);
  told.current = onPrompts;
  useEffect(() => {
    let turn = 0;
    const stop = rulesEvents.subscribe(() => {
      const mine = ++turn;
      inboxApi.settings().then(
        (model) => mine === turn && model.prompts && told.current?.(model.prompts),
        () => {},
      );
    });
    return () => {
      stop();
      turn = -1;
    };
  }, []);

  return (
    <section className="ib-sgroup ib-sgroup-first" aria-labelledby={`${id}-h`} data-rules-section="">
      <div className="ib-rules-heading">
        <h2 id={`${id}-h`}>Rules for your agents</h2>
        <a href={`#${settingsHash({ section: 'prompts', agentDecisions: true })}`}><Icon name="clock" size={15} />Agent decisions</a>
      </div>
      <p>Your own words, added to what agents are told. Plannotator's text stays.</p>
      <div className="ib-card">
        {set.length === 0 ? (
          <div className="ar-empty">
            <span className="ar-ic" aria-hidden="true">
              <Icon name="prompt" size={17} />
            </span>
            <span className="ar-t">
              <span className="ar-l">No rules yet</span>
            </span>
            <button type="button" className="ib-btn ib-sm ib-pri" onClick={() => setEditing('shared')} data-rules-add="">
              Add rules
            </button>
          </div>
        ) : (
          set.map((slot) => (
            <div className="pm-shared ar-slot" key={slot} data-rules-slot={slot}>
              <div className="pm-head">
                {slot === 'shared' ? <span className="ib-chip pm-custom">All agents</span> : <span className="ar-who"><HostMark host={slot} />{AGENT_NAME[slot]}</span>}
                <span className="pm-sp" />
                <button type="button" className="ib-btn ib-sm" onClick={() => setEditing(slot)} data-rules-edit={slot} aria-label={`Edit the rules for ${slotName(slot).toLowerCase()}`}>
                  Edit
                </button>
              </div>
              <RuleLines slot={slot} text={textOf(slot) ?? ''} shown={slot === 'shared' ? null : rules.shared} onPrompts={onPrompts} />
              <UnsentNotes unsent={(rules.unsent ?? []).filter((entry) => entry.slot === slot)} />
            </div>
          ))
        )}
      </div>
      {editing && <RulesEditor rules={rules} first={editing} onClose={() => setEditing(null)} onPrompts={onPrompts} />}
    </section>
  );
}

/**
 * A slot's rules, one line each (a rule with indented lines under it is one), each with its remove button: an agent's
 * saves land here and nowhere else on screen (owner, 2026-12-14: "Just create a settings page where they can see all
 * the rules and remove 'em"). Remove writes at once, no confirm: the Inbox takes that rule out of every list that
 * holds it, as the lists are then, so an agent's rule saved meanwhile stays. A rule an agent kind's own list shares
 * with the rules for all agents (`shown` there: add_rule writes both) is listed once, under all agents.
 */
function RuleLines({ slot, text, shown, onPrompts }: { slot: Slot; text: string; shown: string | null; onPrompts?: (next: InboxPromptsSettings) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const elsewhere = new Set(ruleLinesOf(shown).map((rule) => rule.trimEnd()));
  const listed = ruleLinesOf(text).filter((rule) => !elsewhere.has(rule.trimEnd()));
  // Keyed by the rule (and which copy), not its place: a row stays put when one above it leaves or lands.
  const copies = new Map<string, number>();
  const keyOf = (rule: string) => {
    const copy = (copies.get(rule) ?? 0) + 1;
    copies.set(rule, copy);
    return `${copy}:${rule}`;
  };
  const remove = async (rule: string) => {
    setBusy(rule);
    setError(null);
    try {
      onPrompts?.((await inboxApi.savePrompts({ inbox: { remove_rule: rule.trimEnd() } })).prompts);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The rules were not saved.');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {listed.length > 0 && (
        <ul className="pm-text ar-rules" data-rules-text={slot}>
          {listed.map((rule) => (
            <li className="ar-rule" key={keyOf(rule)} data-rule="">
              <span className="ar-rule-t">{rule.trimEnd()}</span>
              <button type="button" className="ar-rule-x" disabled={busy !== null} onClick={() => void remove(rule)} aria-label={`Remove the rule: ${rule.trim().split('\n')[0]}`} data-rule-remove="">
                <Icon name="x" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="pm-err" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/**
 * Why an agent found here does not get these rules: one line per reason (and per whether Settings → Agents can
 * put it right: only then does the line say how), every agent it holds for named. The Inbox leaves out an agent
 * nothing true can be said about.
 */
const UNSENT_WHY: Record<InboxRulesUnsent['why'], (one: boolean) => string> = {
  none: (one) => `no note in ${one ? 'its' : 'their'} instructions.`,
  edited: (one) => `you edited ${one ? 'its note' : 'their notes'}, so Plannotator leaves ${one ? 'it' : 'them'} as you wrote ${one ? 'it' : 'them'}.`,
  stale: (one) => `Plannotator could not update ${one ? 'its note' : 'their notes'}.`,
};
const UNSENT_FIX: Record<InboxRulesUnsent['why'], ((one: boolean) => string) | null> = {
  none: (one) => ` Turn ${one ? 'it' : 'them'} on in Settings → Agents.`,
  edited: (one) => ` Turn the note off and on in Settings → Agents to replace ${one ? 'it' : 'them'}.`,
  stale: null,
};

function UnsentNotes({ unsent }: { unsent: InboxRulesUnsent[] }) {
  const groups: { why: InboxRulesUnsent['why']; fix: boolean; entries: InboxRulesUnsent[] }[] = [];
  for (const why of Object.keys(UNSENT_WHY) as InboxRulesUnsent['why'][]) {
    for (const fix of [true, false]) {
      const entries = unsent.filter((entry) => entry.why === why && (UNSENT_FIX[why] !== null && entry.fix) === fix);
      if (entries.length > 0) groups.push({ why, fix, entries });
    }
  }
  return groups.map(({ why, fix, entries }) => {
    const one = entries.length === 1;
    return (
      <p className="pm-over" data-rules-unsent={why} data-rules-fix={fix || undefined} data-rules-agents={entries.map((entry) => entry.agent).join(' ')} key={`${why}-${fix}`}>
        Not sent to {entries.map((entry) => INBOX_AGENT_LABELS[entry.agent]).join(', ')}: {UNSENT_WHY[why](one)}
        {fix && UNSENT_FIX[why]?.(one)}
      </p>
    );
  });
}

/** Who a list of MCP tiers is, for the reminder's note. */
export function mcpWho(tiers: readonly InboxMcpTier[]): string {
  if (INBOX_MCP_TIER_LIST.every((tier) => tiers.includes(tier))) return 'agents connected through MCP (T3 Code, Codex and others)';
  const claude =
    tiers.includes('claude_code_old') && tiers.includes('claude_code')
      ? 'Claude Code and other Claude apps'
      : tiers.includes('claude_code_old')
        ? 'older Claude Code (before 2.1.296) and other Claude apps'
        : tiers.includes('claude_code')
          ? 'Claude Code 2.1.296 and later'
          : null;
  return [claude, tiers.includes('other') ? 'agents other than Claude Code' : null].filter(Boolean).join(' and ') + ' through MCP';
}
const INBOX_MCP_TIER_LIST: readonly InboxMcpTier[] = ['claude_code_old', 'claude_code', 'other'];

function RulesEditor({ rules, first, onClose, onPrompts }: { rules: Rules; first: Slot; onClose: () => void; onPrompts?: (next: InboxPromptsSettings) => void }) {
  const phone = usePhone();
  const [slot, setSlot] = useState<Slot>(first);
  const saved = (which: Slot) => (which === 'shared' ? rules.shared : rules.runtimes[which]) ?? '';
  const [draft, setDraft] = useState(saved(first));
  // The slot's rules when the editor opened it: what Save leaves to the person's text (rulesWithLanded).
  const [opened, setOpened] = useState(saved(first));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const own = saved(slot) !== '';
  // Changed elsewhere while open: text the person has not touched follows; typed text stays theirs (Save merges).
  const held = saved(slot);
  useEffect(() => {
    if (draft === opened && held !== opened) {
      setDraft(held);
      setOpened(held);
    }
  }, [held]);
  // No length refuses Save (owner: no limits): the reminder carries as many whole rules as fit, the session's first
  // wake or tool result the rest (server inbox-rules-told.ts).
  const can = !saving && draft.trim() !== saved(slot).trim() && draft.trim() !== '';

  const write = async (typed: string | null) => {
    setSaving(true);
    setError(null);
    // A rule an agent added while this was open ("Don't ask again") is kept: the slot as the Inbox holds it now.
    const now = await inboxApi.settings().then(
      (model) => model.prompts?.rules,
      () => undefined,
    );
    const text = now ? rulesWithLanded(typed, opened, slot === 'shared' ? now.shared : now.runtimes[slot]) : typed;
    const change: InboxPromptsChange = slot === 'shared' ? { inbox: { rules: text } } : { inbox: { runtimes: { [slot]: { rules: text } } } };
    try {
      const next = await inboxApi.savePrompts(change);
      onPrompts?.(next.prompts);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The rules were not saved.');
      setSaving(false);
    }
  };
  const pick = (next: Slot) => {
    setSlot(next);
    setDraft(saved(next));
    setOpened(saved(next));
    setError(null);
  };

  return (
    <Modal labelledBy="ar-ed-title" describedBy="ar-ed-desc" testId="rules-editor" onClose={onClose} ownKeys initialFocus=".pm-area" className={`ib-bi ar-ed${phone ? ' ib-bi-phone' : ''}`}>
      <div className="ib-bi-text">
        <h2 id="ar-ed-title">Rules for your agents</h2>
        <p id="ar-ed-desc">Added to what agents are told about your Inbox. Plannotator's own text stays.</p>
        <textarea
          ref={field}
          className="pm-area ar-area"
          value={draft}
          rows={4}
          placeholder="Write your rules, one per line"
          aria-label={`Rules for ${slotName(slot).toLowerCase()}`}
          onChange={(event) => setDraft(event.target.value)}
          data-rules-field=""
        />
        <div className="ar-lbl" id="ar-for">For</div>
        <div className="ar-seg" role="group" aria-labelledby="ar-for">
          {SLOTS.map((which) => (
            <button type="button" key={which} aria-pressed={which === slot} onClick={() => pick(which)} data-rules-for={which}>
              {slotName(which)}
            </button>
          ))}
        </div>
        <p className="ar-quiet">
          {slot === 'shared' ? 'Each agent gets them from its next session.' : `${AGENT_NAME[slot]} gets these instead of the ones for all agents, from its next session.`}
        </p>
        {error && (
          <p className="pm-err" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="ib-bi-acts">
        {own && (
          <button type="button" className="ib-btn ib-ghost" disabled={saving} onClick={() => void write(null)} data-rules-reset="">
            Back to default
          </button>
        )}
        <span className="ib-bsp" />
        <button type="button" className="ib-btn ib-ghost" onClick={onClose} data-rules-cancel="">
          Cancel
        </button>
        <button type="button" className="ib-btn ib-pri" disabled={!can} onClick={() => void write(draft.trim())} data-rules-save="">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Modal>
  );
}
