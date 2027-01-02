import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { InboxPromptsSettings } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { Tip } from './Tip';

/**
 * Settings -> Prompts' "Background sessions" (issue #6131): added to the Inbox
 * reminder only when a session runs in the background (for example `claude --bg`).
 * Default until changed; cleared, it is off.
 */

export const BACKGROUND_PROMPT_TITLE = 'Background sessions';

const COUNT_WITHIN = 200;

type BackgroundPrompt = NonNullable<InboxPromptsSettings['background_prompt']>;

export function BackgroundPromptSection({
  prompt,
  onPrompts,
}: {
  prompt: BackgroundPrompt;
  onPrompts?: (next: InboxPromptsSettings) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 240)}px`;
  }, [editing, draft]);
  useEffect(() => {
    const el = field.current;
    if (!editing || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    root.current?.querySelector<HTMLElement>('[data-background-prompt-edit]')?.focus();
  });

  const save = async (text: string | null) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await inboxApi.savePrompts({ background_prompt: text });
      onPrompts?.(saved.prompts);
      setEditing(false);
      refocus.current = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'It was not saved.');
    } finally {
      setSaving(false);
    }
  };

  const off = prompt.text === '';
  const state = off ? 'Off' : prompt.text === prompt.default ? 'Default' : 'Custom';
  const length = draft.length;
  const over = length > prompt.max;
  const countId = `${id}-count`;
  const can = !over && draft.trim() !== prompt.text.trim() && !saving;

  return (
    <section className="ib-sgroup" aria-labelledby={`${id}-h`} data-prompts-background-prompt="">
      <h2 id={`${id}-h`}>{BACKGROUND_PROMPT_TITLE}</h2>
      <p>Added to the Inbox reminder only when a session runs in the background. Clear it to turn this off.</p>
      <div className="ib-card" ref={root}>
        <div className="pm-shared" data-prompt-slot="background-prompt">
          <div className="pm-head">
            <span className={`ib-chip${state === 'Custom' ? ' pm-custom' : ''}`} data-background-prompt-state={state.toLowerCase()}>
              {state}
            </span>
            <span className="pm-sp" />
            {!editing && (
              <>
                {prompt.own && state !== 'Default' && (
                  <Tip content="Go back to Plannotator's sentence">
                    <button
                      type="button"
                      className="ib-btn ib-sm ib-ghost pm-ghost"
                      disabled={saving}
                      onClick={() => void save(null)}
                      data-background-prompt-reset=""
                    >
                      Reset to default
                    </button>
                  </Tip>
                )}
                <button
                  type="button"
                  className="ib-btn ib-sm"
                  onClick={() => {
                    setError(null);
                    setDraft(prompt.text);
                    setEditing(true);
                  }}
                  data-background-prompt-edit=""
                  aria-label={`Edit ${BACKGROUND_PROMPT_TITLE.toLowerCase()} prompt`}
                >
                  Edit
                </button>
              </>
            )}
          </div>
          {editing ? (
            <>
              <textarea
                ref={field}
                className="pm-area"
                value={draft}
                aria-label={BACKGROUND_PROMPT_TITLE}
                aria-describedby={length >= prompt.max - COUNT_WITHIN ? countId : undefined}
                aria-invalid={over || undefined}
                data-background-prompt-field=""
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="pm-acts">
                <button
                  type="button"
                  className="ib-btn ib-sm ib-pri"
                  disabled={!can}
                  onClick={() => void save(draft)}
                  data-background-prompt-save=""
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button
                  type="button"
                  className="ib-btn ib-sm ib-ghost pm-ghost"
                  onClick={() => {
                    setEditing(false);
                    setError(null);
                    refocus.current = true;
                  }}
                  data-background-prompt-cancel=""
                >
                  Cancel
                </button>
                <span className="pm-sp" />
                {length >= prompt.max - COUNT_WITHIN && (
                  <span className="pm-count" id={countId} data-over={over || undefined} data-background-prompt-count="">
                    {length.toLocaleString('en-US')} / {prompt.max.toLocaleString('en-US')}
                  </span>
                )}
              </div>
            </>
          ) : (
            !off && (
              <p className="pm-text" data-background-prompt-text="">
                {prompt.text}
              </p>
            )
          )}
          {error && (
            <p className="pm-err" role="alert" data-background-prompt-error="">
              {error}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
