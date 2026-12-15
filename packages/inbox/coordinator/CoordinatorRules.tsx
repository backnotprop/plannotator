/**
 * The coordinator's page, "What it has learned from you": the person's rules this coordinator saved (`rules.saved_by`
 * on the settings read), newest first, each with Edit and Delete. They are the rules of Settings, Rules for your agents:
 * one list, kept the same on every linked computer, so a linked coordinator's are read and changed here too. Its own are
 * those any session known to have run its chat saved (`chat_sessions`; an older Inbox says only the one now). A rule
 * typed in Settings has no record and is not here. Nothing is drawn while it has saved none.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { inboxRuleLine } from '@plannotator/core/inbox-questions';
import type { InboxPromptsChange, InboxPromptsSettings, InboxRuleSavedBy } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { inboxApi } from '../api';
import { shortTime } from '../format';
import { rulesEvents } from './coordinatorEvents';
import { readCoordinators } from './coordinatorStore';

const NOT_SAVED = 'The rule was not saved.';

/** The rules saved by any of these sessions, newest first. */
export function rulesSavedBy(saved: readonly InboxRuleSavedBy[] | undefined, coordinator: Pick<InboxCoordinator, 'chat_agent' | 'chat_sessions'>): InboxRuleSavedBy[] {
  const mine = new Set([...(coordinator.chat_sessions ?? []), ...(coordinator.chat_agent ? [coordinator.chat_agent.session] : [])]);
  return (saved ?? []).filter((rule) => mine.has(rule.session)).reverse();
}

export function CoordinatorRules({ coordinator }: { coordinator: InboxCoordinator }) {
  const [saved, setSaved] = useState<readonly InboxRuleSavedBy[] | undefined>(undefined);
  const [editing, setEditing] = useState<{ rule: string; draft: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [failed, setFailed] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  /** Where focus goes once the list is drawn: that rule's Edit, or (a rule gone) the first control left. */
  const focusTo = useRef<string | null>(null);
  // The newest read or answer wins: a read asked for before a save never draws the list as it was, and none is drawn
  // while a save is out (its answer is the list).
  const turn = useRef(0);
  const read = useCallback(() => {
    const mine = ++turn.current;
    inboxApi.settings().then(
      (model) => mine === turn.current && setSaved(model.prompts?.rules?.saved_by),
      () => {},
    );
  }, []);
  useEffect(() => {
    const heard = () => {
      if (!saving.current) read();
      // The record too: a rule may be the first its agent saved under a new session id (`chat_sessions`).
      void readCoordinators();
    };
    heard();
    const stop = rulesEvents.subscribe(heard);
    return () => {
      stop();
      turn.current += 1;
    };
  }, [read]);
  const open = editing?.rule ?? null;
  useEffect(() => {
    if (open === null) return;
    const field = area.current;
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [open]);
  useEffect(() => {
    if (focusTo.current === null || editing) return;
    // The person moved on while the save was out: focus stays where they put it.
    const at = document.activeElement;
    if (at && at !== document.body && !section.current?.contains(at)) {
      focusTo.current = null;
      return;
    }
    const buttons = [...(section.current?.querySelectorAll<HTMLButtonElement>('[data-co-rule-edit]') ?? [])];
    // The last rule gone, the section is too: focus goes to the page's Back.
    (buttons.find((button) => button.dataset.coRuleEdit === focusTo.current) ?? buttons[0] ?? document.querySelector<HTMLButtonElement>('.ib-co-page [data-co-back]'))?.focus({ preventScroll: true });
    focusTo.current = null;
  });

  const write = async (change: NonNullable<InboxPromptsChange['inbox']>): Promise<InboxPromptsSettings | null> => {
    setBusy(true);
    saving.current = true;
    turn.current += 1;
    setFailed(null);
    try {
      const { prompts } = await inboxApi.savePrompts({ inbox: change });
      setSaved(prompts.rules?.saved_by);
      return prompts;
    } catch {
      // The Inbox's own neutral words, never the route's sentence.
      setFailed(NOT_SAVED);
      read();
      return null;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const close = (rule: string) => {
    focusTo.current = rule;
    setEditing(null);
    setFailed(null);
  };
  const save = async () => {
    if (!editing) return;
    const to = inboxRuleLine(editing.draft);
    if (to === editing.rule) return close(to);
    const prompts = await write({ replace_rule: { from: editing.rule, to } });
    if (!prompts) return;
    const held = [prompts.rules?.shared, ...Object.values(prompts.rules?.runtimes ?? {})].some((list) => (list ?? '').split('\n').some((line) => line.trim() === to));
    // Changed or deleted somewhere else meanwhile: the words typed here stay in the field.
    if (held) close(to);
    else setFailed(NOT_SAVED);
  };
  const remove = async (rule: string) => {
    if (await write({ remove_rule: rule })) focusTo.current = '';
  };

  const rules = rulesSavedBy(saved, coordinator);
  // A rule being edited stays drawn when it went elsewhere meanwhile, so the person's words are not lost with it.
  const shown = editing && !rules.some((rule) => rule.text === editing.rule) ? [{ text: editing.rule, session: '', host: null, at: '' }, ...rules] : rules;
  if (shown.length === 0) return null;
  return (
    <section ref={section} className="ib-co-sec" aria-labelledby="ib-co-learned-h" data-co-learned="">
      <h3 id="ib-co-learned-h">What it has learned from you</h3>
      {shown.map((rule) =>
        editing?.rule === rule.text ? (
          <div className="ib-co-rule ib-co-rule-edit" key={rule.text} data-co-rule="">
            <textarea ref={area} className="ib-co-area" aria-label="Rule" value={editing.draft} rows={2} readOnly={busy} onChange={(e) => setEditing({ rule: rule.text, draft: e.target.value })} dir="auto" />
            <div className="ib-co-editbar">
              <button type="button" className="ib-co-btn ib-co-primary" disabled={busy || !inboxRuleLine(editing.draft)} onClick={() => void save()} data-co-rule-save="">
                Save
              </button>
              <button type="button" className="ib-co-btn ib-co-quiet" disabled={busy} onClick={() => close(rule.text)} data-co-rule-cancel="">
                Cancel
              </button>
              {failed && <span className="ib-co-fail" role="alert">{failed}</span>}
            </div>
          </div>
        ) : (
          <div className="ib-co-rule" key={rule.text} data-co-rule="">
            <span className="ib-co-rulet" dir="auto">{rule.text}</span>
            <span className="ib-co-rulea">
              <time dateTime={rule.at}>{shortTime(rule.at)}</time>
              <button type="button" className="ib-co-link" disabled={busy} onClick={() => { setFailed(null); setEditing({ rule: rule.text, draft: rule.text }); }} aria-label={`Edit the rule: ${rule.text}`} data-co-rule-edit={rule.text}>
                Edit
              </button>
              <button type="button" className="ib-co-link" disabled={busy} onClick={() => void remove(rule.text)} aria-label={`Delete the rule: ${rule.text}`} data-co-rule-delete="">
                Delete
              </button>
            </span>
          </div>
        ),
      )}
      {failed && !editing && <p className="ib-co-fail" role="alert">{failed}</p>}
    </section>
  );
}
