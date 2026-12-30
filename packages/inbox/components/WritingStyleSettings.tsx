import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { InboxPromptsSettings } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { Tip } from './Tip';

/**
 * Settings → Prompts' "How agents write to you" (the owner, 2026-12-08: it replaced Bro mode): one text every agent
 * reads in send_message's `body` field before it writes to the Inbox (packages/shared/inbox/writing-style.ts). The
 * default sentence until the person changes it; cleared, it is off. Edit, Save and Cancel as the page's other boxes;
 * Reset to default once it is the person's own. The count shows only near the cap.
 */

/** The section's title (the owner picks between this and "Writing style"). */
export const WRITING_STYLE_TITLE = 'How agents write to you';

/** The count shows from this many characters short of the cap. */
const COUNT_WITHIN = 80;

type Style = NonNullable<InboxPromptsSettings['writing_style']>;

export function WritingStyleSection({ style, onPrompts }: { style: Style; onPrompts?: (next: InboxPromptsSettings) => void }) {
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
    root.current?.querySelector<HTMLElement>('[data-writing-style-edit]')?.focus();
  });

  const save = async (text: string | null) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await inboxApi.savePrompts({ writing_style: text });
      onPrompts?.(saved.prompts);
      setEditing(false);
      refocus.current = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'It was not saved.');
    } finally {
      setSaving(false);
    }
  };

  const off = style.text === '';
  const state = off ? 'Off' : style.text === style.default ? 'Default' : 'Custom';
  const length = draft.length;
  const over = length > style.max;
  const countId = `${id}-count`;
  const can = !over && draft.trim() !== style.text && !saving;

  return (
    <section className="ib-sgroup" aria-labelledby={`${id}-h`} data-prompts-writing-style="">
      <h2 id={`${id}-h`}>{WRITING_STYLE_TITLE}</h2>
      <p>Added to what every agent reads before it writes to your Inbox. Clear it to turn this off.</p>
      <div className="ib-card" ref={root}>
        <div className="pm-shared" data-prompt-slot="writing-style">
          <div className="pm-head">
            <span className={`ib-chip${state === 'Custom' ? ' pm-custom' : ''}`} data-writing-style-state={state.toLowerCase()}>
              {state}
            </span>
            <span className="pm-sp" />
            {!editing && (
              <>
                {style.own && state !== 'Default' && (
                  <Tip content="Go back to Plannotator's sentence">
                    <button type="button" className="ib-btn ib-sm ib-ghost pm-ghost" disabled={saving} onClick={() => void save(null)} data-writing-style-reset="">
                      Reset to default
                    </button>
                  </Tip>
                )}
                <button
                  type="button"
                  className="ib-btn ib-sm"
                  onClick={() => {
                    setError(null);
                    setDraft(style.text);
                    setEditing(true);
                  }}
                  data-writing-style-edit=""
                  aria-label={`Edit ${WRITING_STYLE_TITLE.toLowerCase()}`}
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
                aria-label={WRITING_STYLE_TITLE}
                aria-describedby={length >= style.max - COUNT_WITHIN ? countId : undefined}
                aria-invalid={over || undefined}
                data-writing-style-field=""
                onChange={(event) => setDraft(event.target.value)}
              />
              <div className="pm-acts">
                <button type="button" className="ib-btn ib-sm ib-pri" disabled={!can} onClick={() => void save(draft)} data-writing-style-save="">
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
                  data-writing-style-cancel=""
                >
                  Cancel
                </button>
                <span className="pm-sp" />
                {length >= style.max - COUNT_WITHIN && (
                  <span className="pm-count" id={countId} data-over={over || undefined} data-writing-style-count="">
                    {length.toLocaleString('en-US')} / {style.max.toLocaleString('en-US')}
                  </span>
                )}
              </div>
            </>
          ) : (
            !off && (
              <p className="pm-text" data-writing-style-text="">
                {style.text}
              </p>
            )
          )}
          {error && (
            <p className="pm-err" role="alert" data-writing-style-error="">
              {error}
            </p>
          )}
          <p className="pm-over" data-writing-style-note="">
            Applies to new agent sessions. In open Claude Code sessions, run <code>/reload-plugins plannotator</code>.
          </p>
        </div>
      </div>
    </section>
  );
}
