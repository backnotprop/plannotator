/**
 * Which agent runs the coordinator, and giving it to another (docs/agent-guides/inbox-coordinator.md, "Switching
 * agents"): the first row of its page's "How it runs". The menu has the agents running now, which take it at once, and
 * the ones the Inbox can start: one with models or efforts to choose shows New message's own choice first, the others
 * start at once. No confirmation: picking the former agent again is the way back.
 *
 * While a new agent starts the chat stays with its agent: `CoordinatorSwitching` says so, with Cancel, on the page and at
 * the top of the chat; a start that failed or waits for the folder to be trusted is the run line's own words and buttons.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { HostMark, Icon } from '../icons';
import { usePhone } from '../phone';
import { errorText } from '../toastError';
import { hostLabel } from '../compose/model';
import { useComposeSessions } from '../compose/useComposeSessions';
import { sessionNameAfter, useSessionNames } from '../compose/sessionNames';
import { useLaunchChoice } from '../compose/useLaunchChoice';
import { launchChoiceHasModels } from '../compose/launchChoice';
import { RunLine } from '../components/RunLine';
import { coordinatorWrites, readCoordinators, useCoordinators, type CoordinatorSwitchTo } from './coordinatorStore';
import { agentMenuOpened, useAgentMenuAsked } from './coordinatorAgentAsk';
import { runningChoices, type StartChoice } from './switchChoices';
import { useChatAgent } from './CoordinatorStillFace';
import type { CoordinatorLines } from './useCoordinatorLines';
import { titleOf } from '../components/rowParts';

/** The agent it has now, by its host: "Claude Code". */
export const chatAgentName = (coordinator: InboxCoordinator, host: string | null): string => {
  const now = coordinator.chat_agent?.host ?? host;
  return now ? hostLabel(now) : 'None';
};

export function CoordinatorAgentRow({ coordinator, host, lines }: { coordinator: InboxCoordinator; host: string | null; lines: CoordinatorLines }) {
  const phone = usePhone();
  const trigger = useRef<HTMLButtonElement>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setRoot(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const asked = useAgentMenuAsked(coordinator.thread_id);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!asked || !root) return;
    setOpen(true);
    agentMenuOpened();
  }, [asked, root]);
  /** A new agent picked whose model or effort can be chosen: the line under the row. */
  const [fresh, setFresh] = useState<StartChoice['agent'] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { live } = useCoordinators();
  // A linked computer's coordinator: the agents running and startable there.
  const { model } = useComposeSessions(open || fresh !== null, undefined, null, coordinator.machine ?? null);
  const nameOf = useSessionNames();
  const now = useChatAgent(coordinator.thread_id);
  const shown = now?.host ?? coordinator.chat_agent?.host ?? host;
  const starts = model?.launch?.agents ?? [];
  const running = model ? runningChoices(model, coordinator, live) : [];
  const start = fresh ? (starts.find((a) => a.agent === fresh) ?? null) : null;
  const choice = useLaunchChoice(fresh, start?.choices, phone);

  const go = (to: CoordinatorSwitchTo) => {
    setBusy(true);
    setError(null);
    coordinatorWrites
      .switchAgent(coordinator.id, to)
      .then(() => {
        setFresh(null);
        trigger.current?.focus();
      })
      .catch((cause) => setError(errorText(cause, 'That did not work; try again.')))
      .finally(() => setBusy(false));
  };
  const pickNew = (agent: StartChoice) => {
    setError(null);
    if (agent.choices && (launchChoiceHasModels(agent.choices) || agent.choices.efforts.length > 0)) setFresh(agent.agent);
    else go({ launch: { agent: agent.agent } });
  };
  return (
    <>
      <div className="ib-co-set">
        <span>Agent</span>
        <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
          <Menu.Trigger ref={trigger} className="ib-co-pick" aria-label={`Agent: ${chatAgentName(coordinator, shown)}. Switch`} disabled={busy} data-co-agent={shown ?? ''}>
            {shown && <HostMark host={shown} agent={now?.session ?? coordinator.chat_agent?.session} />}
            <span className="ib-co-pickl">{chatAgentName(coordinator, shown)}</span>
            <Icon name="chevD" size={13} />
          </Menu.Trigger>
          <Menu.Portal container={root ?? undefined}>
            {phone && <Menu.Backdrop className="ib-pm-scrim" />}
            <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
              <Menu.Popup className="ib-pm ib-co-agm" aria-label="Switch agent" data-co-agent-menu="">
                {!model && <p className="ib-co-agnone">Reading your agents…</p>}
                {running.length > 0 && (
                  <Menu.Group>
                    <Menu.GroupLabel className="ib-pm-glabel">Running now</Menu.GroupLabel>
                    {running.map(({ target, worksOn }) => {
                      const named = nameOf(target);
                      const name = named ?? hostLabel(target.host, target.runtime);
                      const line = worksOn ? lines.byId.get(worksOn) : undefined;
                      const after = worksOn ? `working on ${line ? titleOf(line.row) : 'one of its threads'}` : named ? sessionNameAfter(target) : target.project.name;
                      return (
                        <Menu.Item key={target.session} className="ib-pmi" label={`${name} ${after}`} disabled={worksOn !== null} onClick={() => go({ session: target.session })} data-co-agent-running={target.session}>
                          <HostMark host={target.host} agent={target.session} />
                          <span className="ib-co-agn" dir="auto">
                            {name}
                          </span>
                          <span className="ib-co-aga" dir="auto">
                            {after}
                          </span>
                        </Menu.Item>
                      );
                    })}
                  </Menu.Group>
                )}
                {starts.length > 0 && (
                  <Menu.Group>
                    <Menu.GroupLabel className="ib-pm-glabel">Start new</Menu.GroupLabel>
                    {starts.map((agent) => (
                      <Menu.Item key={agent.agent} className="ib-pmi" label={`New ${agent.name}`} onClick={() => pickNew(agent)} data-co-agent-start={agent.agent}>
                        <HostMark host={agent.agent} />
                        <span className="ib-co-agn">{agent.name}</span>
                      </Menu.Item>
                    ))}
                  </Menu.Group>
                )}
                {model && running.length === 0 && starts.length === 0 && <p className="ib-co-agnone">No other agent is running, and starting agents from the Inbox is off.</p>}
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      {start && (
        <div className="ib-co-agnew" data-co-agent-new={start.agent}>
          <span className="ib-co-agnewl">
            <HostMark host={start.agent} />
            New {start.name}
          </span>
          {choice.button('ib-co-pick')}
          <span className="ib-co-agnewb">
            <button type="button" className="ib-co-btn ib-co-quiet" disabled={busy} onClick={() => setFresh(null)} data-co-agent-back="">
              Cancel
            </button>
            <button type="button" className="ib-co-btn ib-co-primary" disabled={busy} onClick={() => go({ launch: { agent: start.agent, ...choice.send } })} data-co-agent-go="">
              Switch
            </button>
          </span>
          {choice.menu()}
        </div>
      )}
      {error && (
        <p className="ib-error ib-co-agerr" role="alert" data-co-agent-error="">
          {error}
        </p>
      )}
      <CoordinatorSwitching coordinator={coordinator} host={shown} />
    </>
  );
}

/** The agent picked that has not taken the chat yet: how its start goes, who has the chat meanwhile, and Cancel. */
export function CoordinatorSwitching({ coordinator, host }: { coordinator: InboxCoordinator; host: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const switching = coordinator.switching;
  if (!switching) return null;
  const cancel = () => {
    setBusy(true);
    setError(null);
    coordinatorWrites
      .switchAgent(coordinator.id, { cancel: true })
      .catch((cause) => setError(errorText(cause, 'That did not work; try again.')))
      .finally(() => setBusy(false));
  };
  const run = switching.run;
  // Its ordinary start is one sentence of our own; anything else (trust, a failure, Terminal) is the run line's.
  const plain = !run || run.state === 'starting' || run.state === 'working';
  const still = `${chatAgentName(coordinator, host)} still runs this coordinator.`;
  return (
    <div className="ib-co-switching" data-co-switching={switching.launch_id} data-over={switching.over ? '' : undefined} role="status">
      {plain ? (
        <span className="ib-run" data-run="starting">
          <span className="ib-run-main">
            <span className="ib-run-spin" aria-hidden="true" />
            <span className="ib-run-text">{`Starting ${hostLabel(switching.agent)}…`}</span>
          </span>
        </span>
      ) : (
        <RunLine run={run} canOpen={false} ofMessage={false} onChanged={() => void readCoordinators()} />
      )}
      <p className="ib-co-hint">
        {still}{' '}
        <button type="button" className="ib-co-link" disabled={busy} onClick={cancel} data-co-switch-cancel="">
          Cancel
        </button>
      </p>
      {error && (
        <p className="ib-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
