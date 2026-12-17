/**
 * An action item's command once it is pressed: one line that keeps its height from the press to the end, so nothing
 * under it moves (the owner, 2026-12-17: "we just do a lot of layout shifting with all the output"). Running, it says
 * what the command says now, or the page it asks the person to open (with the code to type there), or the question it
 * waits on with a field for the answer; done, its command, a check and how long it took. The output is one press away
 * (the arrow at the line's right end), in a box of fixed height that scrolls inside. A failed run opens at its last
 * lines by itself.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { inboxRunLink, inboxRunQuestion, INBOX_RUN_INPUT_MAX } from '@plannotator/core/inbox-run-asks';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { Tip } from '@plannotator/ui/components/inbox-thread/Tip';
import type { RunView } from '../../data/runApi';
import { Icon } from '../../icons';
import { RunOutput } from './RunOutput';
import { runStatus } from './runCardWords';

const secs = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);

export function ActionRunRow({
  command,
  run,
  computer,
  canRun,
  stoppable,
  pressing,
  onStop,
  onAgain,
  onAnswer,
  more,
}: {
  command: string;
  /** Null between the press and the computer's first answer. */
  run: RunView | null;
  computer: string;
  /** The item is open: Run again is offered once it ended. */
  canRun: boolean;
  /** Stop is offered: it runs, or a run the Inbox lost still does. */
  stoppable: boolean;
  pressing: boolean;
  onStop: () => void;
  onAgain: () => void;
  /** Sends the answer to the question it waits on; resolves when the computer took it. */
  onAnswer: (text: string, secret: boolean) => Promise<void>;
  /** Drawn in the opened panel under the output (the needs-a-terminal note, a press's note). */
  more?: ReactNode;
}) {
  const live = !run || run.state === 'starting' || run.state === 'running';
  const failed = !!run && run.state === 'failed';
  // A failed run opens at its last lines (when it fails, or already failed when drawn); the person may close it.
  const [open, setOpen] = useState(failed);
  useEffect(() => {
    if (failed) setOpen(true);
  }, [failed]);

  // The press took the command's block (and its Run) away: focus goes to this line's Stop, not to the page.
  const stopRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const at = document.activeElement;
    if (!at || at === document.body) stopRef.current?.focus({ preventScroll: true });
  }, []);

  // The whole command shows in the panel only when the line cannot hold it.
  const long = command.trim().includes('\n') || command.trim().length > 72;
  const head = command.split('\n')[0]!.trim() + (command.trim().includes('\n') ? ' …' : '');
  const link = run && live ? inboxRunLink(run.lines, run.partial) : null;
  const question = run && run.state === 'running' ? inboxRunQuestion(run) : null;
  const mark = live ? <span className="ib-rb-dot" aria-hidden="true" /> : run!.state === 'done' ? <Icon name="check" /> : failed ? <Icon name="xCircle" /> : <Icon name="stop" />;
  const time = run ? (live ? `${Math.floor(run.duration_ms / 1000)} s` : secs(run.duration_ms)) : '';
  const lastLine = run ? (run.partial.trim() || [...run.lines].reverse().find((l) => l.trim() !== '') || '') : '';

  let now: ReactNode = null;
  if (!run || run.state === 'starting') now = <span className="ib-acr-said">Starting…</span>;
  else if (question) now = <AnswerField key={question.text} question={question.text} secret={question.secret} onAnswer={onAnswer} />;
  else if (link) now = <OpenLink link={link} computer={computer} />;
  else if (live) now = <span className="ib-acr-said">{lastLine || 'No output yet.'}</span>;
  else if (failed) now = <span className="ib-acr-said ib-bad">{run!.needs_terminal ? 'This one needs a terminal' : run!.exit_code !== null ? `exit code ${run!.exit_code}` : runStatus(run!).text}</span>;
  else if (run!.state !== 'done') now = <span className="ib-acr-said">{runStatus(run!).text}</span>;

  return (
    <div className="ib-acr-run" data-run-state={run?.state ?? 'starting'} data-open={open || undefined}>
      <div className="ib-acr-row" data-action-run-row="">
        <span className={`ib-acr-mark ib-${live ? 'live' : run!.state}`}>{mark}</span>
        <code className="ib-acr-cmd" title={command}>
          {head}
        </code>
        <span className="ib-acr-now" data-run-now="">
          {now}
        </span>
        <span className="ib-acr-time" aria-hidden={live || undefined}>
          {time}
        </span>
        {live || stoppable ? (
          <button ref={stopRef} type="button" className="ib-btn ib-ghost ib-sm ib-acr-stop" aria-disabled={pressing || !run || undefined} onClick={() => !pressing && run && onStop()} data-action-run-stop="">
            Stop
          </button>
        ) : (
          canRun && (
            <Tip content="Run again">
              <button type="button" className="ib-acr-icon" aria-label={`Run again: ${head}`} aria-disabled={pressing || undefined} onClick={() => !pressing && onAgain()} data-action-run-again="">
                <Icon name="replay" />
              </button>
            </Tip>
          )
        )}
        <Tip content={open ? 'Hide output' : 'Show output'}>
          <button type="button" className="ib-acr-icon ib-acr-more" aria-expanded={open} aria-label={open ? 'Hide output' : 'Show output'} onClick={() => setOpen((v) => !v)} data-run-more-toggle="">
            <Icon name={open ? 'chevU' : 'chevD'} />
          </button>
        </Tip>
      </div>
      {open && (
        <div className="ib-acr-panel" data-run-panel="">
          <div className={`ib-acr-full${long ? '' : ' ib-short'}`}>
            {long && <pre>{command}</pre>}
            <Tip content="Copy">
              <button type="button" className="ib-acr-icon" aria-label="Copy the command" onClick={() => void copyTextToClipboard(command)}>
                <Icon name="copy" />
              </button>
            </Tip>
          </div>
          {run && <RunOutput run={run} />}
          {run?.error && (
            <p className="ib-rb-warn" data-run-error="">
              <Icon name="warn" />
              <span>{run.error}</span>
            </p>
          )}
          {more}
        </div>
      )}
    </div>
  );
}

/** The page the command asks the person to open: one link, its host named; or, opened by the command itself, a word. */
function OpenLink({ link, computer }: { link: NonNullable<ReturnType<typeof inboxRunLink>>; computer: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="ib-acr-ask" data-run-link="">
      {link.opened ? (
        <span className="ib-acr-said">{`It opened ${link.label === 'Open the page' ? 'a page' : 'the sign-in page'} on ${computer}`}</span>
      ) : null}
      <a className={`ib-acr-link${link.opened ? ' ib-quiet' : ''}`} href={link.url} target="_blank" rel="noopener noreferrer" data-run-open="">
        {link.opened ? link.host : <span className="ib-acr-l">{link.label}</span>}
        {!link.opened && <span className="ib-acr-s">{link.label === 'Open the page' ? 'Open' : 'Sign in'}</span>}
        {!link.opened && <span className="ib-acr-host">{link.host}</span>}
        <Icon name="external" />
      </a>
      {link.code && (
        <button
          type="button"
          className="ib-acr-code"
          onClick={() => void copyTextToClipboard(link.code!).then((ok) => setCopied(ok))}
          aria-label={`Copy the code ${link.code}`}
          data-run-code=""
        >
          <code>{link.code}</code>
          <Icon name={copied ? 'check' : 'copy'} />
        </button>
      )}
    </span>
  );
}

/** The question the command waits on, and one field: Enter sends it. Masked for a password or a token; never kept. */
function AnswerField({ question, secret, onAnswer }: { question: string; secret: boolean; onAnswer: (text: string, secret: boolean) => Promise<void> }) {
  const ref = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState(false);
  return (
    <span className="ib-acr-ask" data-run-question="">
      <span className="ib-acr-q">{question}</span>
      <input
        ref={ref}
        className="ib-acr-input"
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        spellCheck={false}
        maxLength={INBOX_RUN_INPUT_MAX}
        aria-label={question}
        data-1p-ignore=""
        data-lpignore="true"
        data-bwignore=""
        data-form-type="other"
        disabled={sending}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const field = event.currentTarget;
          setSending(true);
          void onAnswer(field.value, secret).finally(() => {
            // Nothing kept in the window.
            field.value = '';
            setSending(false);
          });
        }}
        data-run-answer=""
      />
    </span>
  );
}
