/**
 * The editor's "what changed", over its Edit tab while a paired cloud agent's change waits for the person (changed.ts):
 * who changed it and that it is off until they turn it on, each field that differs with what it was, and the prompt's
 * line diff. Turn on (the foot, the switch, the ⋯ menu) then approves what is shown here. Shown, it tells the Inbox the
 * person looked (`seen`), so the list's notice goes; the change stays here until they turn it on.
 */
import { Fragment, useEffect } from 'react';
import type { InboxScheduledRow } from '@plannotator/core/inbox-scheduled-types';
import { Icon } from '../icons';
import { fieldChanges, headWords, promptDiff, wholeWords } from './changed';
import { scheduledApi } from './client';
import { putScheduled } from './store';
import { runWhenWords } from './words';

const SIGN = { del: '−', add: '+', same: ' ' } as const;
const SAID = { del: 'Removed: ', add: 'Added: ', same: '' } as const;

export function ChangedView({ record, shown }: { record: InboxScheduledRow | null; shown: boolean }) {
  const change = record?.cloud_change;
  const unseen = !!change && !change.seen_at;
  useEffect(() => {
    if (!record || !change || !unseen || !shown) return;
    // Nothing to say if it does not reach the Inbox: the notice stays, and the next look tries again.
    scheduledApi.seen(record.id, change.at).then((answer) => putScheduled(answer.scheduled), () => {});
  }, [record?.id, change?.at, unseen, shown]);
  if (!record || !change) return null;
  const fields = fieldChanges(record);
  const diff = change.before ? promptDiff(change.before.prompt, record.prompt) : [];
  const whole = wholeWords(record);
  return (
    <section className="ib-sgroup st-group st-changed" aria-label="What changed" data-routine-changed-view="">
      <p className="st-changed-head">
        <Icon name="pen" size={14} />
        <span>
          {headWords(record)} <span className="st-mut">{runWhenWords(change.at)}</span>
        </span>
      </p>
      {whole && <p className="st-mut st-changed-note">{whole}</p>}
      {(fields.length > 0 || diff.length > 0) && (
        <div className="st-kv st-changed-kv">
          {fields.map((field) => (
            <Fragment key={field.label}>
              <span className="st-k">{field.label}</span>
              <span className="st-changed-v" data-routine-changed-field={field.label}>
                <span dir="auto">{field.now}</span>
                <span className="st-mut st-was" dir="auto">
                  was {field.was}
                </span>
              </span>
            </Fragment>
          ))}
          {diff.length > 0 && (
            <>
              <span className="st-k">Prompt</span>
              <div className="st-diff" role="list" aria-label="The prompt's changes" data-routine-changed-prompt="">
                {diff.map((line, index) =>
                  line.op === 'gap' ? (
                    <div key={index} role="listitem" className="st-dl st-mut" data-op="gap">
                      {line.count === 1 ? '1 line unchanged' : `${line.count} lines unchanged`}
                    </div>
                  ) : (
                    <div key={index} role="listitem" className="st-dl" data-op={line.op}>
                      <span className="st-dsign" aria-hidden="true">
                        {SIGN[line.op]}
                      </span>
                      <span className="ib-sr">{SAID[line.op]}</span>
                      <span dir="auto">{line.text || ' '}</span>
                    </div>
                  ),
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
