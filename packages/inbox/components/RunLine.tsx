import { useState } from 'react';
import { inboxRunInRex, inboxRunInT3, type InboxLaunchAgent, type InboxRun } from '@plannotator/core/inbox-types';
import { INBOX_ORCA_IN_TERMINAL, INBOX_ORCA_STARTED, INBOX_ORCA_TOO_OLD, inboxOrcaFallbackWords, inboxOrcaInTerminalWords, inboxOrcaNotPassedWords, inboxOrcaStartingWords } from '@plannotator/core/inbox-launch-choice';
import { INBOX_REX_SERVER_AWAY, INBOX_REX_SHARED, INBOX_RUN_REX_NOT_CONNECTED, INBOX_RUN_T3_NOT_CONNECTED, INBOX_T3_NOT_HERE, INBOX_TURN_FAILED_WORDS, inboxT3RefusedWords } from '@plannotator/core/inbox-run-line';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { InboxApiError, inboxApi } from '../api';
import { whenTime } from '../format';
import { useWaitingAgents } from '../planRecovery';
import { ThreadBoatLimit, ThreadClaudeReset, ThreadLimitReset } from './LimitReset';
import { Icon } from '../icons';
import { hostLabel } from '../compose/model';
import { REX_WAITING_WORDS } from '../agents/model';
import { OwnRunLine } from './OwnRunLine';
import { RunStop } from './RunStop';
import { useMinuteClock } from './Undelivered';
import { useHeldWrite } from './heldWrite';
import { useRunSteps } from '../data/runSteps';
import { RunStepsDone } from '../parts/RunSteps';
import { WorkLine } from '../parts/WorkLine';

/** "4 min" since `since`; nothing under a minute (never "1 min" a few seconds in). */
function minutesSince(since: string | null, now: number): string | null {
  if (!since) return null;
  const min = Math.floor((now - Date.parse(since)) / 60_000);
  return min >= 1 ? `${min} min` : null;
}

/** `claude attach 4f1c9a2e` on screen; the command copied also changes into the folder first. */
const shownCommand = (command: string) => command.replace(/^cd .*? && /, '');

const STOP_TIP = 'Stops the session. Commands it started in the background keep running.';


/**
 * A launched thread's run line (UX screens 05, 06, 08, 09, 11, 12, 14, 15): one
 * quiet line under the latest message, in place of the delivery line, saying
 * what the agent the person started is doing. It goes away while the agent
 * rests (`run` null: the thread draws nothing). Stop is a text button; the
 * bordered buttons are where something is blocked on the person: Open in
 * Terminal (a session waiting on Terminal, one that can't start; it is on no
 * menu, so it shows only then), and for an untrusted folder the owner's Trust
 * folder, which also works on a phone. No keyboard shortcuts.
 */
/**
 * `canOpen`: this window can open Terminal on this launch (the thread's rule: on the Inbox's computer, with
 * a session or a folder to trust). `canReaddress`: the waiting message can go to another session (Send to
 * another session is shown under the line).
 */
/**
 * `machine`: another machine's thread (remote launch): Stop, Try again and Trust folder go to that machine;
 * `machineName` names it in a clone's words ("Mac mini isn't signed in to github.com"). `onChangeUrl`: a clone no repo
 * answered (E5) offers Change the URL, which reopens New message with the URL in the filter.
 *
 * Clone from a git URL (approval "launch-create-clone", E1-E11): "Cloning acme/billing-api · Claude Code starts next"
 * with Cancel, git's percent and a thin bar after a few seconds; a failed clone says why (sign-in, no such repo,
 * network) and keeps the message, with Try again (and Copy clone command, or Change the URL); a cancelled one says
 * nothing was kept; a repo that brings hooks, MCP servers or settings waits for Trust and start.
 */
/** `machine`: the linked machine the launch runs on (its steps are read there), null for this Inbox's own. `reply`: the reply it is under. */
export function RunLineAfter({ launchId, agent, coordinatorChat, machine = null, reply = null }: { launchId: string; agent: InboxLaunchAgent; coordinatorChat?: boolean; machine?: string | null; reply?: string | null }) {
  // A turn that is over: its steps are read once, nothing more is asked of a linked machine.
  const steps = useRunSteps(launchId, machine, false, reply);
  return steps && steps.ended_at !== undefined ? <RunStepsDone steps={steps} name={coordinatorChat ? null : hostLabel(agent)} /> : null;
}

export function RunLine(props: Parameters<typeof AgentRunLine>[0]) {
  // Started by the person's own start command (config.json `inboxStarts`): its own short line (OwnRunLine.tsx).
  return props.run.own ? <OwnRunLine run={props.run} own={props.run.own} machine={props.machine ?? null} onChanged={props.onChanged} /> : <AgentRunLine {...props} />;
}

function AgentRunLine({
  run,
  canOpen,
  canReaddress = false,
  machine = null,
  machineName = null,
  ofMessage = true,
  onChanged,
  onChangeUrl,
  coordinatorChat,
  footWork = false,
  stoppable = false,
  agentName,
}: {
  /** Its name beside others of its kind ("Claude Code 2"); else the agent's own. */
  agentName?: string;
  footWork?: boolean;
  /** Stop wherever it may still run: while it starts, or reads failed or stopped. */
  stoppable?: boolean;
  run: InboxRun;
  canOpen: boolean;
  canReaddress?: boolean;
  machine?: string | null;
  machineName?: string | null;
  /** False: the start carries none of the person's words (a coordinator given to a new agent), so none are said to be kept. */
  ofMessage?: boolean;
  onChanged: () => void;
  onChangeUrl?: (url: string) => void;
  coordinatorChat?: boolean;
}) {
  const [busy, setBusy] = useState<null | 'stop' | 'open' | 'retry' | 'trust'>(null);
  const [error, setError] = useState<string | null>(null);
  const held = useHeldWrite(setError); // Stop, Retry or Trust held for the thread's linked computer: a status until it confirms
  // While one is on its way the buttons stay busy: a second press would send it again.
  const [resetting, setResetting] = useState(false);
  const locked = busy !== null || held.waiting || resetting;
  /** Try again on an agent in Rex that may still run: why nothing started, as a plain note (it is not an error). */
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [cloneCopied, setCloneCopied] = useState(false);
  const [whatsIn, setWhatsIn] = useState(false);
  const clone = run.clone ?? null;
  // The machine in a clone's words: its name, else this computer (a sentence's first word takes a capital).
  const where = machineName ?? 'this computer';
  const Where = machineName ?? 'This computer';
  const inFoot = footWork && run.state === 'working';
  const paused = run.state === 'waiting_limit';
  const known = useWaitingAgents(run.agent === 'codex' ? 'codex' : 'claude', machine);
  const waiting = paused ? Math.max(1, run.waiting_agents ?? known) : undefined;
  const ticking = paused || run.state === 'waiting_answer' || run.state === 'waiting_terminal';
  const now = useMinuteClock(ticking);
  const name = agentName ?? hostLabel(run.agent);
  const minutes = ticking ? minutesSince(run.since, now) : null;
  const act = async (what: 'stop' | 'open' | 'retry' | 'trust') => {
    setBusy(what);
    setError(null);
    setNote(null);
    try {
      if (what === 'stop') await inboxApi.launchStop(run.launch_id, machine);
      else if (what === 'retry') await inboxApi.launchRetry(run.launch_id, machine);
      else if (what === 'trust') await inboxApi.launchTrust(run.launch_id, run.trust?.warning ?? null, machine);
      else await inboxApi.launchOpen(run.launch_id);
      onChanged();
    } catch (cause) {
      if (what === 'retry' && cause instanceof InboxApiError && (cause.code === 'launch_in_rex' || cause.code === 'launch_in_t3')) {
        setNote(cause.message);
        return;
      }
      if (held.say(cause, what === 'open' ? 'Terminal did not open; copy the command instead.' : 'That did not work; try again.', { delivered: onChanged })) return;
      // The folder changed since this line was read: draw the new warning for the next click.
      if (cause instanceof InboxApiError && cause.code === 'trust_warning_changed') onChanged();
    } finally {
      setBusy(null);
    }
  };
  /** E4: the clone as one command, to run by hand on that machine (git's own sign-in prompts work there). */
  const copyClone = async () => {
    if (!clone) return;
    const ok = await copyTextToClipboard(cloneCommand(clone));
    setCloneCopied(ok);
    if (ok) setTimeout(() => setCloneCopied(false), 1500);
    else setError('Could not copy; select the command and copy it.');
  };
  const copy = async () => {
    if (!run.attach_command) return;
    const ok = await copyTextToClipboard(run.attach_command);
    setCopied(ok);
    if (ok) setTimeout(() => setCopied(false), 1500);
    else setError('Could not copy; select the command and copy it.');
  };

  // Started in T3 Code: T3 runs its thread and has no Stop from outside, so no Stop here.
  const inT3 = inboxRunInT3(run);
  // Started in Orca: the same, its chat is Orca's (no public command stops it).
  const inOrca = !!run.orca && !run.orca.unavailable && !run.orca.refused;
  const orcaAway = run.state === 'starting' || run.state === 'working' ? inboxOrcaFallbackWords(run.orca) : null;
  const stop = inT3 || inOrca ? null : (
    <RunStop tip={STOP_TIP} disabled={locked} onStop={() => void act('stop')} />
  );
  const openTerminal = (
    <button type="button" className="ib-btn ib-sm" disabled={locked} onClick={() => void act('open')} data-run-open="">
      <Icon name="terminal" size={14} />
      Open in Terminal
    </button>
  );
  const attach = run.attach_command && (
    <span className="ib-run-cmd" data-run-attach="">
      <code>{shownCommand(run.attach_command)}</code>
      <button type="button" className="ib-run-btn" onClick={() => void copy()} aria-label={`Copy ${shownCommand(run.attach_command)}`}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );

  let icon: 'spin' | 'warn' | 'stop' = 'spin';
  let text: React.ReactNode;
  let actions: React.ReactNode = null;
  const retry = (words: string) => (
    <button type="button" className="ib-btn ib-sm" disabled={locked} onClick={() => void act('retry')} data-run-retry="">
      {words}
    </button>
  );
  const kept = ofMessage ? 'Your message is kept.' : '';
  let bar: number | null = null;
  // Started in Rex (Settings → Agents' "Start new agents in"): its tab is the way in; Stop (when given) closes that tab.
  const inRex = inboxRunInRex(run);
  const rexLine = inRex ? run.rex!.line : null;
  // In Rex, Stop closes its tab: only when the Inbox knows that tab.
  const stopHere = inRex && !run.rex!.stops ? null : stop;
  switch (run.state) {
    case 'starting':
      text = run.again ? `Starting ${name} again…` : inOrca ? (
        run.orca!.started ? <span data-run-orca="">{INBOX_ORCA_STARTED}</span> : inboxOrcaStartingWords(name)
      ) : inT3 ? (
        run.t3!.started ? (
          <span data-run-t3="">Started in T3 Code</span>
        ) : (
          `Starting ${name} in T3 Code…`
        )
      ) : inRex ? (
        rexLine ? (
          <span data-run-rex="">
            Started in <bdi>{rexLine}</bdi>
          </span>
        ) : (
          `Starting ${name} in Rex…`
        )
      ) : (
        <>
          Starting {coordinatorChat ? 'in' : `${name} in`} <bdi>{run.project}</bdi>…
          {/* E11: the name was taken between the pick and the clone. */}
          {clone?.renamed_from && clone.folder_shown ? (
            <span className="ib-run-sub" data-run-clone-renamed="">
              Cloned into {clone.folder_shown}: {lastName(clone.renamed_from)} was taken by then.
            </span>
          ) : null}
        </>
      );
      actions = stoppable ? stopHere : null;
      break;
    case 'cloning':
      // E1, E2.
      text = (
        <>
          Cloning {clone?.slug ?? run.project}
          {clone?.pct != null ? ` · ${clone.pct}%` : ''} · {name} starts next
        </>
      );
      bar = clone?.pct ?? null;
      actions = (
        <button type="button" className="ib-run-btn" disabled={locked} onClick={() => void act('stop')} data-run-clone-cancel="">
          Cancel
        </button>
      );
      break;
    case 'clone_failed': {
      icon = 'warn';
      const slug = clone?.slug ?? run.project;
      const host = clone?.host ?? '';
      const copyCommand = clone && (
        <button type="button" className="ib-btn ib-sm" onClick={() => void copyClone()} data-run-clone-copy="">
          {cloneCopied ? 'Copied' : 'Copy clone command'}
        </button>
      );
      if (clone?.error === 'auth') {
        // E4.
        text = (
          <>
            <b>Couldn't clone {slug}.</b> {Where} isn't signed in to {host}. {kept}
            <span className="ib-run-sub">
              Sign in to {host} on {where}, then try again.
            </span>
          </>
        );
        actions = (
          <>
            {retry('Try again')}
            {copyCommand}
          </>
        );
      } else if (clone?.error === 'not_found') {
        // E5.
        text = (
          <>
            <b>Couldn't clone {slug}.</b> {host} has no such repo, or {where} can't see it. {kept}
          </>
        );
        actions = (
          <>
            {onChangeUrl && clone && (
              <button type="button" className="ib-btn ib-sm" onClick={() => onChangeUrl(clone.url)} data-run-clone-change="">
                Change the URL
              </button>
            )}
            {retry('Try again')}
          </>
        );
      } else if (clone?.error === 'network') {
        // E6.
        text = (
          <>
            <b>
              Couldn't reach {host} from {where}.
            </b>{' '}
            {kept}
          </>
        );
        actions = retry('Try again');
      } else {
        // git failed another way (or the Inbox closed during the clone): its own words, and the command to run by hand.
        text = (
          <>
            <b>Couldn't clone {slug}.</b> {clone?.error_text ? `${clone.error_text.trim().split('\n').at(-1)} ` : ''}
            {kept}
          </>
        );
        actions = (
          <>
            {retry('Try again')}
            {copyCommand}
          </>
        );
      }
      break;
    }
    case 'clone_cancelled':
      // E7.
      icon = 'stop';
      text = `You cancelled the clone. Nothing was kept on ${where}. Your reply starts it again.`;
      actions = (
        <button type="button" className="ib-run-btn" disabled={locked} onClick={() => void act('retry')} data-run-retry="">
          Clone again
        </button>
      );
      break;
    case 'working':
      // When Reply is unavailable the same action stays on the run line.
      text = inFoot ? null : (
        <WorkLine run={run} machine={machine} fallback={`${name} is working`} phone={false} lists={[]} onWaiting={() => null} />
      );
      actions = stopHere;
      break;
    case 'waiting_limit': {
      const native = inRex && run.agent === 'claude-code';
      const back = Date.parse(run.limit_wait?.resets_at ?? '');
      actions = <>{(!native || now >= back) && retry('Try again')}{stopHere}</>;
      break;
    }
    case 'waiting_answer':
      // A permission prompt asked above, as a question card (screen 09): answering it is the action.
      text = (
        <>
          {name} is waiting on your answer{minutes ? ` · ${minutes}` : ''}
        </>
      );
      actions = stopHere;
      break;
    case 'waiting_terminal':
      icon = 'warn';
      // Its Rex pane says it waits on the person (a prompt in that tab): the Agents row's Show in Rex goes there.
      if (inRex) {
        text = (
          <>
            <b>
              {name} is waiting on you in Rex{REX_WAITING_WORDS[run.rex!.waiting ?? 'other']}
            </b>
            {minutes ? ` · ${minutes}` : ''}
          </>
        );
        actions = stopHere;
        break;
      }
      text = (
        <>
          <b>{name} is waiting on a permission prompt</b>
          {minutes ? ` · ${minutes}` : ''}
          {canOpen ? null : <span className="ib-run-sub">Answer it in Terminal on your Mac:</span>}
        </>
      );
      actions = (
        <>
          {canOpen && openTerminal}
          {attach}
          {stop}
        </>
      );
      break;
    case 'stopped':
      icon = 'stop';
      // `cause`: the host's words for a stop that was not the person's (`LaunchHost.stoppedNote`). Anyone's reply starts it again.
      // In Rex, a reply waiting while its old process may still run: never "Your reply starts it again" meanwhile.
      text =
        run.rex?.held === 'may_run'
          ? `${name} may still be running in Rex. Your reply waits for it to connect, or starts it again in a minute or two.`
          : run.rex?.held === 'still_runs'
            ? // The process found may be in its tab or wherever the person resumed it: never says which.
              `${name} is still running. Your reply waits for it.`
            : run.stopped_by_person && run.since
              ? `You stopped ${name} at ${whenTime(run.since)}. Your reply starts it again.`
              : run.held === 'may_run'
                ? `${name} may still be running. Your reply waits for it to connect, or starts it again in a minute or two.`
                : run.cause
                  ? `${name} stopped. ${run.cause}`
                  : `${name} stopped. Your reply starts it again.`;
      actions = stoppable && !run.stopped_by_person ? stopHere : null;
      break;
    case 'failed':
      icon = 'warn';
      if (run.turn_error) {
        text = (
          <>
            <b>
              {/* The agent's own error is the note above, so the line says only that it couldn't answer; or its own `cause` (signed out), with no note. */}
              {run.cause ?? `${name} ${INBOX_TURN_FAILED_WORDS}.`}
            </b>{' '}
            {kept}
          </>
        );
        // A turn for nothing Try again may send again (a Ship note, another thread's item, a refusal): no button.
        actions = run.no_retry ? null : retry('Try again');
        break;
      }
      // E10: a cloned repo that brings hooks, MCP servers or settings starts once the person trusts it (decision 4a).
      if (clone?.brings && clone.brings.length > 0 && run.untrusted && run.trust) {
        text = (
          <>
            <b>
              <bdi>{run.project}</bdi> has its own {bringsWords(clone.brings)}.
            </b>{' '}
            {name} starts once you trust the folder.
            {whatsIn && run.trust.warning ? (
              <span className="ib-run-sub" data-run-trust-warning="">
                {run.trust.warning}
              </span>
            ) : null}
          </>
        );
        actions = (
          <>
            <button type="button" className="ib-btn ib-sm" disabled={locked} onClick={() => void act('trust')} data-run-trust="">
              Trust and start
            </button>
            {run.trust.warning && (
              <button type="button" className="ib-btn ib-sm" aria-expanded={whatsIn} onClick={() => setWhatsIn((open) => !open)} data-run-whats-in="">
                What's in it
              </button>
            )}
          </>
        );
        break;
      }
      text = (
        <>
          {inRex && run.cause === INBOX_RUN_REX_NOT_CONNECTED ? (
            <b>{name} opened in Rex but hasn't connected to the Inbox.</b>
          ) : inT3 && run.cause === INBOX_RUN_T3_NOT_CONNECTED ? (
            <b>{name} opened in T3 Code but hasn't connected to the Inbox.</b>
          ) : inOrca && run.cause === INBOX_ORCA_IN_TERMINAL ? (
            <b>{inboxOrcaInTerminalWords(name)}</b>
          ) : inOrca && run.cause === INBOX_ORCA_TOO_OLD ? (
            <b>{inboxOrcaNotPassedWords(name)}</b>
          ) : (
            <b>{name} didn't start{run.again ? ' again' : ''}.</b>
          )} {run.cause ?? ''} {kept}
          {/* Create a folder (E8): the folder the Send made is not taken away when the agent doesn't start. */}
          {run.made_folder ? (
            <span className="ib-run-sub" data-run-made-folder="">
              {run.made_folder} was made and stays.
            </span>
          ) : null}
          {run.trust?.warning ? (
            <span className="ib-run-sub" data-run-trust-warning="">
              {run.trust.warning}
            </span>
          ) : null}
          {run.untrusted && !run.trust ? (
            <span className="ib-run-sub" data-run-trust-howto="">
              {run.trust_covers_home ? (
                "This folder can't be trusted because trust would cover your home folder. Start in a project folder with its own git repo."
              ) : run.home_folder ? (
                "Your home folder can't be trusted. Start in a folder inside it."
              ) : (
                <>To trust it, run {name} here in a terminal on the Inbox's computer.</>
              )}
            </span>
          ) : null}
        </>
      );
      actions = (
        <>
          {run.trust && (
            <button type="button" className="ib-btn ib-sm" disabled={locked} onClick={() => void act('trust')} data-run-trust="">
              Trust folder
            </button>
          )}
          {canOpen && !inRex && !inT3 && openTerminal}
          {/* An agent T3 Code runs that never connected: the Inbox can start nothing again, so no Try again. */}
          {!run.no_retry && (
            <button type="button" className="ib-btn ib-sm" disabled={locked} onClick={() => void act('retry')} data-run-retry="">
              Try again
            </button>
          )}
          {stoppable && stopHere}
        </>
      );
      break;
    case 'missing':
      icon = 'warn';
      text = (
        <>
          <b>{name} isn't on this computer any more.</b> Your reply is waiting. Install {name} again and it goes in{canReaddress ? ', or send the reply to another session.' : '.'}
        </>
      );
      break;
  }

  return (
    <div className="ib-run" data-work-in-foot={inFoot ? '' : undefined} data-run={run.state} data-run-again={run.again ? '' : undefined} tabIndex={-1}>
      {!((paused || run.turn_error) && (run.usage_limit || run.usage_limit_boat)) && <span className="ib-run-main">
        {icon === 'spin' ? (run.state !== 'working' && !coordinatorChat && <span className="ib-run-spin" aria-hidden="true" />) : icon === 'warn' ? <Icon name="warn" size={14} /> : <span className="ib-run-stopmark" aria-hidden="true" />}
        <span className="ib-run-text" role={run.state === 'failed' || run.state === 'waiting_terminal' || run.state === 'clone_failed' ? 'status' : undefined}>
          {text}
          {run.rex?.unavailable && (run.state === 'starting' || run.state === 'working') && (
            <span className="ib-run-sub" data-run-rex-away="">
              {run.rex.why === 'server' ? INBOX_REX_SERVER_AWAY : run.rex.why === 'shared' ? INBOX_REX_SHARED : "Rex isn't open on this computer, so it started in the background."}
            </span>
          )}
          {note && (
            <span className="ib-run-sub" data-run-note="">
              {note}
            </span>
          )}
          {run.t3?.unavailable && (run.state === 'starting' || run.state === 'working') && (
            <span className="ib-run-sub" data-run-t3-away="">
              {INBOX_T3_NOT_HERE}
            </span>
          )}
          {orcaAway && (
            <span className="ib-run-sub" data-run-orca-away="">
              {orcaAway}
            </span>
          )}
          {run.t3?.refused && (run.state === 'starting' || run.state === 'working') && (
            <span className="ib-run-sub" data-run-t3-refused="">
              {inboxT3RefusedWords(run.t3)}
            </span>
          )}
          {run.rex?.refused && (run.state === 'starting' || run.state === 'working') && (
            <span className="ib-run-sub" data-run-rex-refused="">
              Rex didn't open a tab for it, so it started in the background.
            </span>
          )}
          {bar !== null && (
            <span className="ib-run-bar" aria-hidden="true" data-run-clone-bar="">
              <i style={{ width: `${bar}%` }} />
            </span>
          )}
        </span>
      </span>}
      {(paused || run.turn_error) && run.usage_limit === 'codex' ? (
        <ThreadLimitReset waiting={waiting} returnTime={run.limit_wait?.resets_at} machine={machine} computer={machineName} tryAgain={paused || run.no_retry ? null : () => act('retry')} beside={actions} locked={locked} onUsing={setResetting} />
      ) : (paused || run.turn_error) && run.usage_limit_boat ? (
        <ThreadBoatLimit returnTime={run.limit_wait?.resets_at} beside={actions} />
      ) : (paused || run.turn_error) && run.usage_limit === 'claude-code' ? (
        <ThreadClaudeReset waiting={waiting} returnTime={run.limit_wait?.resets_at} machine={machine} computer={machineName} beside={actions} />
      ) : (
        actions && <span className="ib-run-acts">{actions}</span>
      )}
      {held.view(error, (text) => (
        <p className="ib-error" role="alert" data-run-error="">
          {text}
        </p>
      ))}
    </div>
  );
}

/** "hooks and MCP servers", "hooks, MCP servers and settings": what a cloned repo brings (E10). */
function bringsWords(brings: readonly string[]): string {
  if (brings.length <= 1) return brings[0] ?? '';
  return `${brings.slice(0, -1).join(', ')} and ${brings.at(-1)}`;
}

/** A path's last folder. */
const lastName = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? path;

/** E4's Copy clone command: the URL as git takes it, its branch, and the folder it was going to. */
export function cloneCommand(clone: { url: string; branch: string | null; folder_shown: string | null }): string {
  const quote = (text: string) => (/^[A-Za-z0-9_./:@~+-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);
  // `~/` stays outside the quotes, so the shell still reads it as home.
  const folder = (path: string) => (path.startsWith('~/') ? `~/${quote(path.slice(2))}` : quote(path));
  return ['git clone', ...(clone.branch ? ['--branch', quote(clone.branch)] : []), quote(clone.url), ...(clone.folder_shown ? [folder(clone.folder_shown)] : [])].join(' ');
}
