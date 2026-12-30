/**
 * What a run block shows between its command and its buttons: where it runs, the secrets it uses or needs (with the
 * one field, when it is here), warnings, the output as it comes, and how it ended. The `:::run` card (RunCard) and an
 * action item's command (ActionCommandRun) draw the same part, so a run reads the same wherever it was pressed.
 */
import type { ReactNode } from 'react';
import { inboxRunUnusableWords, type ParsedInboxRun } from '@plannotator/core/inbox-run-blocks';
import type { RunStateWire, RunView } from '../../data/runApi';
import { Icon } from '../../icons';
import { RunOutput } from './RunOutput';
import { goToField, runHint, runStatus, useFieldPlaces } from './runCardWords';
import { secretKeptWords } from './SecretCard';
import { SecretField } from './SecretField';

export function RunDetails({
  messageId,
  block,
  state,
  agent,
  card,
  onSaveAndRun,
  status,
  told = true,
}: {
  messageId: string;
  block: ParsedInboxRun;
  state: RunStateWire | null;
  agent: string;
  /** The element the block is drawn in, for where a secret's field is from here ("Save it above"). */
  card: HTMLElement | null;
  /** The last secret it waits for is saved: run it. */
  onSaveAndRun: () => void;
  /** Drawn at the end of the "On <computer> · in <folder>" line (an action item's command has no head for it). */
  status?: ReactNode;
  /** What the agent got, under a run that ended: an action item's command says nothing (its Done carries the run). */
  told?: boolean;
}) {
  const view = state?.blocks[block.key] ?? null;
  const run = state?.runs[block.key] ?? null;
  const live = run?.state === 'starting' || run?.state === 'running';
  const computer = state?.computer ?? 'your computer';
  const needs = view?.needs ?? [];
  const fromShell = view?.from_shell ?? [];
  const using = view?.uses.filter((name) => !needs.includes(name) && !fromShell.includes(name)) ?? [];
  const places = useFieldPlaces(card, needs.filter((name) => !(view?.fields.includes(name) ?? false)), view?.field_at);
  const unusable = inboxRunUnusableWords(block.uses_unusable);
  return (
    <>
      <p className="ib-rb-where" data-run-where="">
        <span>{view?.folder_missing ? `That folder isn't on ${computer}: ${view.folder ?? 'the project has no folder'}` : `On ${computer} · in ${view?.folder ?? '…'}`}</span>
        {status}
      </p>
      {using.length > 0 && (
        <p className="ib-rb-uses" data-run-uses="">
          <Icon name="lock" />
          {`Uses ${using.join(', ')}`}
        </p>
      )}
      {fromShell.length > 0 && (
        <p className="ib-rb-uses" data-run-from-shell="">
          <Icon name="lock" />
          {`Uses ${fromShell.join(', ')} from your shell`}
        </p>
      )}
      {unusable && (
        <p className="ib-rb-warn" data-run-unusable="">
          <Icon name="warn" />
          <span>{unusable}</span>
        </p>
      )}
      {view?.lookalike && (
        <p className="ib-rb-warn" data-run-lookalike="">
          <Icon name="warn" />
          <span>{view.lookalike}</span>
        </p>
      )}
      {view?.shell_note && (
        <p className="ib-rb-warn" data-run-shell-note="">
          <Icon name="warn" />
          <span>{view.shell_note}</span>
        </p>
      )}
      {needs.map((name) => {
        const here = view?.fields.includes(name) ?? false;
        return (
          <div key={name} className="ib-rb-need" data-run-needs={name}>
            <p className="ib-rb-needs-l">
              <Icon name="lock" />
              {`Needs ${name}`}
              {!here && (
                <button type="button" className="ib-btn ib-ghost ib-sm" onClick={() => void goToField(name, view?.field_at?.[name])} data-run-needs-go="">
                  {places[name] ? `Save it ${places[name]}` : 'Save it in its card'}
                </button>
              )}
            </p>
            {here && (
              <>
                {/* The last secret it waits for: one press saves it and runs. */}
                <SecretField messageId={messageId} name={name} {...(needs.length === 1 && !live ? { saveLabel: 'Save and run', onDone: onSaveAndRun } : {})} />
                <p className="ib-rb-hint" data-secret-kept="">
                  {secretKeptWords(state, agent)}
                </p>
              </>
            )}
          </div>
        );
      })}
      {run && !((run.error || run.interrupted === 'lost') && run.total_lines === 0) && <RunOutput run={run} />}
      {run?.error && (
        <p className="ib-rb-warn" data-run-error="">
          <Icon name="warn" />
          <span>{run.error}</span>
        </p>
      )}
      {run?.waiting_for_input && (
        <p className="ib-rb-warn" data-run-waiting="">
          <Icon name="keyboard" />
          <span>It looks like it's waiting for you to type something. You can't type into it here: stop it and run it in your terminal.</span>
        </p>
      )}
      {run?.needs_terminal && (
        <p className="ib-rb-warn" data-run-needs-terminal="">
          <Icon name="keyboard" />
          <span>It needs a terminal to finish (it asked for a password or a sign-in). Run it in your terminal instead.</span>
        </p>
      )}
      {run && !live && told && (
        <p className="ib-rb-hint" data-run-hint="">
          {runHint(run, agent, computer)}
        </p>
      )}
    </>
  );
}

/** How a run stands, at the card's head or beside an action item's command: words, and a dot while it runs. */
export function RunStatusLine({ run }: { run: RunView }) {
  const status = runStatus(run);
  // Screen readers hear the state as it changes, not each second's count.
  const heard = run.state === 'running' ? 'Running' : status.text;
  return (
    <span className={`ib-rb-status ib-${status.tone}`} data-run-status="">
      {status.tone === 'live' && <span className="ib-rb-dot" aria-hidden="true" />}
      <span aria-hidden="true">{status.text}</span>
      <span className="ib-sr" aria-live="polite">
        {heard}
      </span>
    </span>
  );
}
