import { useEffect, useMemo, useRef, useState } from 'react';
import { inboxCardLinkLabel, inboxCardRefIsLinkOnly, inboxCardRefsOf, inboxCardStartBody, type InboxCardWire, type InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { initialLaunchChoice, type InboxLaunchChoice, type InboxLaunchChoices } from '@plannotator/core/inbox-launch-choice';
import { inboxApi, type ComposeSessionsModel, type MachineView } from '../api';
import { heldStartOf, useHeldReads, useHeldStarts } from '../compose/heldStart';
import { LaunchChoiceButton, LaunchChoiceMenu } from '../compose/LaunchChoiceMenu';
import { launchChoiceHasModels, launchChoiceSend } from '../compose/launchChoice';
import { linkedToMachines } from '../compose/linkedToMachines';
import { composeGroups, SCRATCH_PICK, startStatusLine, type ComposeStart, type ComposeTarget, type MachineLaunchProject } from '../compose/model';
import { PhoneToSheet } from '../compose/PhoneToSheet';
import { useSessionNames } from '../compose/sessionNames';
import { HERE, toStartKey, type ToMachine } from '../compose/toMachines';
import { ToPicker, type ToGive } from '../compose/ToPicker';
import { TrustDetails } from '../compose/TrustDetails';
import { useLinkedTarget } from '../compose/useLinkedTarget';
import { useMachineLaunches } from '../compose/useMachineLaunches';
import { tildePath } from '../format';
import { Icon } from '../icons';
import type { CardAgent } from './cardRoute';
import type { GivePlaces, GiveTrust } from './giveCard';
import { shortRef } from './model';
import { noAgentRunning } from '../inboxes/current';

/** The card as its message says it: a New card is one before it is made. */
export type GivenWords = Pick<InboxCardWire, 'id' | 'title' | 'notes' | 'refs' | 'prs'>;

export interface GiveListProps {
  open: boolean;
  words: GivenWords;
  /** The linked computer the card lives on; null for this one. */
  from: string | null;
  /** The card's project: where a new agent starts, and whose agents come first. */
  project: { id: string; name: string; root: string } | null;
  places: GivePlaces;
  machines: readonly MachineView[];
  sessions: ComposeSessionsModel | null;
  home: string | null;
  phone: boolean;
  /** Where a phone's sheet is drawn. */
  host: HTMLElement | null;
  onGive: (agent: CardAgent, trust: GiveTrust | null) => void;
  onClose: () => void;
}

/** "Give to…": the running agents, then new ones, with a tab per linked computer. A press on a row gives the card at once. */
export function GiveList(props: GiveListProps) {
  // The linked computers are read while the list is open; a phone's sheet stays mounted for its way out.
  return props.open || props.phone ? <OpenGiveList {...props} /> : null;
}

const choicesFor = (given: InboxLaunchChoices | undefined, project: string): InboxLaunchChoices | undefined => {
  if (!given?.default_model || given.default_for === project) return given;
  const { default_model: _named, default_for: _for, ...rest } = given;
  return rest;
};

function OpenGiveList({ open, words, from, project, places, machines: all, sessions, home, phone, host, onGive, onClose }: GiveListProps) {
  const here = useHeldStarts(sessions);
  const linked = open && all.some((m) => !m.self && m.state !== 'revoked');
  const there = useHeldReads(useMachineLaunches(linked, null));
  const { linkedSessions } = useLinkedTarget(linked, there, here?.projects ?? [], null);
  const nameOf = useSessionNames();
  const blockOf = (machine: string | null): InboxComposeLaunch | undefined => (machine === null ? here?.launch : there.reads.get(machine)?.launch);

  const machines = useMemo<ToMachine[]>(() => {
    const mine: ToMachine = { key: HERE, machine: null, name: places.machineName(null), self: true, asleep: false, since: null, home, groups: [], launch: null, notice: null };
    return linkedToMachines(mine, linked ? all : [], there.reads, linkedSessions, null, here?.launch)
      .filter((m) => places.takes(from) || m.machine === from)
      .map((m) => {
        const own = m.machine === from;
        const same = own ? project : (blockOf(m.machine)?.projects.find((p) => p.name === project?.name) ?? null);
        const current = same ? { id: same.id, root: same.root } : null;
        if (!own && !places.takes(m.machine)) return { ...m, groups: [], launch: null, notice: m.asleep ? null : `${m.name} needs a newer Plannotator to take cards from here.`, current };
        const starts = m.launch && !m.asleep && m.launch.projects.some((p) => p.id !== SCRATCH_PICK) ? m.launch : null;
        const rows = m.self ? (here?.projects ?? []) : (linkedSessions.get(m.machine!) ?? []);
        return { ...m, groups: composeGroups(rows, current), launch: starts, current };
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, linked, there.reads, linkedSessions, here, home, from, project?.id]);

  const [choices, setChoices] = useState<ReadonlyMap<string, InboxLaunchChoice>>(new Map());
  const [menu, setMenu] = useState<{ key: string; choices: InboxLaunchChoices } | null>(null);
  const [say, setSay] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ agent: CardAgent; trust: GiveTrust; folder: string } | null>(null);
  useEffect(() => {
    if (open) return;
    setMenu(null);
    setSay(null);
    setAsk(null);
  }, [open]);
  const offered = (start: ComposeStart, machine: string | null) => {
    const given = choicesFor(blockOf(machine)?.agents.find((a) => a.agent === start.agent)?.choices, start.project.id);
    return given && (launchChoiceHasModels(given) || given.efforts.length > 0) ? given : null;
  };
  const choiceOf = (key: string, given: InboxLaunchChoices) => choices.get(key) ?? initialLaunchChoice(given);

  const reading = useRef(false);
  const start = async (picked: ComposeStart) => {
    const at = picked.project as MachineLaunchProject;
    const machine = at.machine ?? null;
    const why = at.exists ? startStatusLine(picked, heldStartOf(blockOf(machine), picked.agent)) : `The folder of ${at.name} is not there any more.`;
    if (why) return setSay(why);
    if (reading.current) return;
    reading.current = true;
    const given = offered(picked, machine);
    const agent: CardAgent = { kind: 'launch', machine, launch: { agent: picked.agent, name: picked.name, project: { id: at.id, name: at.name, root: at.root }, ...(given ? launchChoiceSend(choiceOf(toStartKey(machine, picked.agent, at.id), given)) : {}) } };
    // What starting there trusts is read as New message reads it, for this folder; unread, the start itself says so.
    const read = await inboxApi.composeSessions(null, { agent: picked.agent, project: at.id }, machine).catch(() => null);
    reading.current = false;
    const untrusted = read?.launch?.agents.find((a) => a.agent === picked.agent)?.untrusted?.[at.id];
    if (!untrusted) return onGive(agent, null);
    setAsk({ agent, trust: { folder: untrusted.folder, facts: untrusted.facts ?? [] }, folder: tildePath(untrusted.folder, machine === null ? home : (there.reads.get(machine)?.home ?? null)) });
  };
  const pick = (target: ComposeTarget, machine: string | null) => onGive({ kind: 'session', session: target.session, host: target.host, name: nameOf(target) ?? target.label ?? null, project: target.project.id || null, machine }, null);

  const modelMenu = menu && (
    <LaunchChoiceMenu
      choice={choiceOf(menu.key, menu.choices)}
      choices={menu.choices}
      phone={phone}
      onClose={() => setMenu(null)}
      onChoice={(next) => setChoices((was) => new Map(was).set(menu.key, next))}
    />
  );
  const settled = here !== null && (!linked || there.settled);
  const give: ToGive = {
    none: settled ? noAgentRunning() : 'Looking for agents…',
    model: (row, machine) => {
      const given = offered(row, machine);
      const key = toStartKey(machine, row.agent, row.project.id);
      return given ? (
        // Its own press: the row under it gives the card.
        <span className="ib-give-model" onClick={(event) => event.stopPropagation()}>
          <LaunchChoiceButton choice={choiceOf(key, given)} choices={given} open={menu?.key === key} className="ib-give-modelb" onToggle={() => setMenu((was) => (was?.key === key ? null : { key, choices: given }))} />
        </span>
      ) : null;
    },
    foot: (
      <>
        {say && (
          <p className="ib-error ib-give-say" role="alert">
            {say}
          </p>
        )}
        <MessageFoot words={words} />
        {phone && modelMenu}
      </>
    ),
  };
  const opensOn = from ?? HERE;
  const shared = { groups: [], selected: null, machines, opensOn, start: null, onStart: (picked: ComposeStart) => void start(picked), onPick: pick, onClose, give };
  const trust = ask && (
    <div className="ib-cp-picker ib-give-trust" data-give-trust="" onKeyDown={(event) => event.key === 'Escape' && (event.preventDefault(), event.stopPropagation(), setAsk(null))}>
      <TrustDetails folder={ask.folder} facts={ask.trust.facts ?? []} said={null} />
      <div className="ib-give-trustacts">
        <button type="button" className="ib-btn ib-ghost" onClick={() => setAsk(null)}>
          Back
        </button>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
        <button type="button" className="ib-btn ib-pri" autoFocus data-give-trust-go="" onClick={() => onGive(ask.agent, ask.trust)}>
          Trust and give
        </button>
      </div>
    </div>
  );
  if (phone)
    return (
      <>
        <PhoneToSheet open={open && !ask} host={host} {...shared} />
        {trust}
      </>
    );
  return (
    <div className="ib-give" data-compose-to="" data-menu={menu ? '' : undefined}>
      {trust ?? <ToPicker home={home} phone={false} {...shared} />}
      {modelMenu}
    </div>
  );
}

const listed = (parts: readonly string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** What the agent gets, in a line that opens to the message; which agent had the card before is not in it, as no agent is picked yet. */
function MessageFoot({ words }: { words: GivenWords }) {
  const [opened, setOpened] = useState(false);
  const refs = inboxCardRefsOf(words);
  const one = refs.length === 1 ? refs[0]! : null;
  const links = one ? (one.source === 'web' ? inboxCardLinkLabel(one.url) : inboxCardRefIsLinkOnly(one) ? one.ref : shortRef(one.ref)) : refs.length > 1 ? `${refs.length} links` : null;
  const gets = listed(['the title', ...(words.notes?.trim() ? ['notes'] : []), ...(links ? [links] : [])]);
  return (
    <div className="ib-give-told">
      <button type="button" aria-expanded={opened} data-give-message="" onMouseDown={(event) => event.preventDefault()} onClick={() => setOpened((was) => !was)}>
        <span dir="auto">It gets {gets}</span>
        <Icon name={opened ? 'chevU' : 'chevD'} size={14} />
      </button>
      {opened && (
        <div className="ib-give-body" dir="auto">
          {inboxCardStartBody(words)}
        </div>
      )}
    </div>
  );
}
