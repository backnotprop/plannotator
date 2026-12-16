/**
 * New coordinator (docs/agent-guides/inbox-coordinator.md), only while the `coordinator` switch is on: the sidebar's
 * entry opens New message with a new agent session in To and the Coordinator chip pressed (`openNewCoordinator`).
 * Send makes the coordinator with the first message, before its agent starts. Older servers promote it afterwards
 * through the thread's "Make this a coordinator" action. A To that cannot give a coordinator's
 * chat (another computer's agent; a session already running here can) is refused before anything is sent, in the rules' own words
 * (packages/shared/inbox/coordinator.ts `chatRefusal`). A make that fails leaves the thread as an ordinary one: it
 * opens, and the toast says why. Its words are kept as a draft as New message's are (Escape keeps them), the chip
 * with them (`InboxDraft.coordinator`): reopened while the switch is on, the draft is New coordinator again, its Send
 * makes the coordinator; off, it is a plain draft that keeps the field. To starts on this computer by default while the
 * chip is pressed; turned off, To starts as New message's would. With it pressed, compose never offers "Send to that
 * thread" (an old thread could not be made a coordinator by this Send).
 */
import { useState } from 'react';
import { chatRefusal, makeRefusal } from '../../shared/inbox/coordinator';
import type { CoordinatorLinkedProject, InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { composerToast, openComposer } from '../compose/openComposer';
import type { ComposeSent } from '../compose/ComposeDialog';
import { useCoordinators } from './coordinatorStore';
import { farTicks, toggleLinked, useCoordinatorComputers } from './coordinatorComputers';
import { makeSentCoordinator } from './makeSentCoordinator';
import { addTick, alsoOfTicks, folderOfTick, tickRows, ticksLabel, toggleTick, type CoordinatorTicks } from './coordinatorTicks';
import { folderProject, SCRATCH_PICK, type LaunchProject } from '../compose/model';
import type { FolderTicks } from '../compose/FolderMenu';

export const NEW_COORDINATOR = 'New coordinator';
/** The thread "…" menu's own words, the chip's Tip and name. */
const MAKE_COORDINATOR = 'Make this a coordinator';

/** The sidebar's New coordinator: New message, a new session of the agent the person started last in To, the chip on. */
export const openNewCoordinator = (): void => openComposer({ body: '', to: 'new', coordinator: true });

/**
 * Why this Send cannot be made a coordinator (null: it can): its thread must be on this computer (`machine` null: a new
 * session it starts or a session already running here), as `chatRefusal` reads a chat's root; either has an agent.
 */
export function coordinatorSendRefusal(machine: string | null, session: string | null = null, live: readonly InboxCoordinator[] = []): string | null {
  const chat = chatRefusal(machine ? null : { id: 'new', thread_id: 'new' }, true);
  // A session already running here that is a live coordinator's agent: one session is never two coordinators' agent.
  return (chat ?? makeRefusal(live, 'new', { session, of: (c) => c.chat_agent?.session }))?.message ?? null;
}

/** Only this computer's projects (a linked machine's agent cannot be a coordinator's chat), while `on`. */
export function localStartsOf<L extends { projects: readonly object[] }>(launch: L | undefined, on: boolean): L | undefined {
  return on && launch ? ({ ...launch, projects: launch.projects.filter((p) => !(p as { machine?: string | null }).machine) } as L) : launch;
}

/**
 * Compose's side of it: the chip (only when opened as New coordinator, or reopening a draft kept with it while the
 * switch is on; turned off, compose is a plain New message beside it), the check its Send makes, To's default start on
 * this computer while it is pressed (`starts`), what the draft keeps (`kept`, `draft`), and the make after a kept
 * draft's Send (`onSent`; New coordinator's own request makes it, composeRequestOf).
 */
export function useCoordinatorCompose(asked: boolean | undefined, keptOnDraft = false) {
  const { on: switchOn, live } = useCoordinators();
  const fromDraft = !asked && keptOnDraft && switchOn;
  const shown = !!asked || fromDraft;
  const [on, setOn] = useState(true);
  const pressed = shown && on;
  // The other projects ticked beside the one To starts in, and "All projects" (coordinatorTicks.ts).
  const [also, setAlso] = useState<readonly LaunchProject[]>([]);
  const [all, setAll] = useState(true);
  // And those ticked on linked computers, which it only starts agents in (coordinatorComputers.ts).
  const [linked, setLinked] = useState<readonly CoordinatorLinkedProject[]>([]);
  const computers = useCoordinatorComputers(pressed);
  // To's own start may have moved to one of them with the chip off: never ticked twice.
  const beside = (start: LaunchProject) => also.filter((p) => p.id !== start.id);
  // Off, the field is kept as the draft had it: the switch on again, the draft is New coordinator again.
  const kept = pressed || (keptOnDraft && !switchOn);
  const sent: Pick<ComposeSent, 'coordinator' | 'coordinatorScope' | 'coordinatorLinked'> = pressed ? {
    coordinator: true,
    ...(!all || also.length || linked.length ? { coordinatorScope: all ? 'all' : 'ticked' } : {}),
    ...(linked.length ? { coordinatorLinked: linked } : {}),
  } : {};
  return {
    on: pressed,
    computers,
    kept,
    draft: kept ? { coordinator: true as const } : {},
    refusal: (machine: string | null, session?: string | null) => (pressed ? coordinatorSendRefusal(machine, session ?? null, live) : null),
    starts: <L extends { projects: readonly object[] }>(launch: L | undefined) => localStartsOf(launch, pressed),
    onSent: (sent: ComposeSent) => {
      if (fromDraft && sent.coordinator) void makeSentCoordinator(sent.threadId, composerToast, sent.coordinatorScope, sent.coordinatorLinked, sent.madeCoordinator);
    },
    /** The folder menu's ticks while the chip is pressed and To starts on this computer; `setStart`: the one it sits in moved. */
    menu: (start: { project: LaunchProject; machine: string | null; create?: unknown; clone?: unknown }, offered: readonly LaunchProject[], setStart: (project: LaunchProject) => void) => {
      if (!pressed || start.machine) return null;
      // Compose's list has the linked computers' projects too: those are `far`'s, under their own computer.
      const projects = localStartsOf({ projects: offered }, true)!.projects;
      const now: CoordinatorTicks = { start: start.project, also: beside(start.project) };
      const keep = (next: CoordinatorTicks) => {
        setAlso(next.also);
        if (next.start.id !== start.project.id) setStart(next.start);
      };
      const ticks: FolderTicks = { ids: new Set([start.project.id, ...also.map((p) => p.id)]), sits: start.project.id, all, onAll: () => setAll(!all), onToggle: (project) => keep(toggleTick(now, project)), far: farTicks(computers, linked, (project, machine) => setLinked(toggleLinked(linked, project, machine, computers))) };
      // A folder the Send makes, or clones into, can only be the one it sits in: the one it sat in stays ticked beside it.
      // One still to be made or cloned is not there to open: it goes.
      const keepStart = () => !start.create && !start.clone && (folderOfTick(start.project) !== null || projects.some((p) => p.id === start.project.id)) ? setAlso([...now.also, start.project]) : undefined;
      // "New scratch folder": the same; pressed again, it gives its place back to the first project ticked (true: done).
      const scratch = () => {
        if (start.project.id !== SCRATCH_PICK) return void keepStart();
        if (now.also.length > 0) keep(toggleTick(now, start.project));
        return now.also.length > 0;
      };
      return { ticks, beside: keepStart, scratch, groups: null, projects: tickRows(projects, [start.project, ...also]), add: (folder: string, name: string, known?: LaunchProject) => keep(addTick(now, known ?? folderProject(folder, name))) };
    },
    /** To's folder button: every ticked project's name. */
    label: (start: LaunchProject) => (pressed ? ticksLabel([start, ...beside(start), ...linked].map((p) => p.name)) : start.name),
    /** What the Send's start carries, and what its make asks for: nothing more than before when nothing was ticked. */
    launch: pressed && also.length > 0 ? { also: alsoOfTicks(also) } : {},
    sent,
    chip: shown ? <CoordinatorChip on={on} onToggle={() => setOn(!on)} /> : null,
  };
}

/** The Board chip's look: pressed, Send makes the thread a coordinator; unpressed, it is an ordinary New message. */
function CoordinatorChip(props: { on: boolean; onToggle: () => void }) {
  return (
    <Tip content={MAKE_COORDINATOR}>
      <button type="button" className="ib-cp-board" aria-pressed={props.on} aria-label={MAKE_COORDINATOR} data-compose-coordinator="" onClick={props.onToggle}>
        <span className="ib-cp-board-box" aria-hidden="true">
          {props.on && <Icon name="check" size={11} />}
        </span>
        Coordinator
      </button>
    </Tip>
  );
}
