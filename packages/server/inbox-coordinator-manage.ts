/**
 * What the person does to a coordinator in the window, by command for an agent they asked
 * (docs/agent-guides/inbox-coordinator.md, "Making and managing one by command"): `create`, and on a named one `set`
 * (its name, setup, instructions and face), `switch`, `wake`, `clear`, `end`. Through the commands' route
 * (inbox-coordinator-agent.ts), which checks who asks and names them in the coordinator's activity.
 *
 * Each runs the window's own press (inbox-coordinator-routes.ts `press`, `make`), so its checks, its refusals and what
 * the coordinator's agent is told are the window's. What is new here is only the names: an agent says "ledger on Mini",
 * the window's own words, where the press takes ids.
 */
import { realpathSync } from "node:fs";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, CoordinatorComputersWire, InboxCoordinatorSettings } from "@plannotator/shared/inbox/coordinator-types";
import { cleanLine, cleanLines, COORDINATOR_CAPS, coordinatorInstructionsOf, coordinatorStartAgents, isFieldRefusal, settingsPatchOf } from "@plannotator/shared/inbox/coordinator-fields";
import { summaryLinesShown } from "@plannotator/shared/inbox/coordinator-cleared";
import { COORDINATOR_TOTS, isCoordinatorTot } from "@plannotator/shared/inbox/coordinator-tot";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { ghostQuoted } from "@plannotator/shared/inbox/ghost-thread";
import type { InboxCoordinatorRoutes } from "./inbox-coordinator-routes";
import { COORDINATOR_RUN_LIMITS } from "./inbox-coordinator-run";
import { coordinatorSettings } from "./inbox-coordinators";

export const COORDINATOR_MANAGE_VERBS = ["create", "set", "switch", "wake", "clear", "end"] as const;
export type CoordinatorManageVerb = (typeof COORDINATOR_MANAGE_VERBS)[number];
export const isCoordinatorManageVerb = (verb: string): verb is CoordinatorManageVerb => (COORDINATOR_MANAGE_VERBS as readonly string[]).includes(verb);

export interface CoordinatorManageAsk {
  verb: CoordinatorManageVerb;
  name?: string;
  /** `create`: the thread whose chat becomes one; absent, a new chat with `agent` in `project` or `folder`, its first words `body`. */
  thread?: string;
  agent?: string;
  model?: string;
  effort?: string;
  project?: string;
  folder?: string;
  body?: string;
  /** `switch`: a running agent's session, instead of a new `agent`; or `cancel` the switch under way. */
  to?: string;
  cancel?: boolean;
  /** `set`. Names, or ids; `[]` of nothing never: "all" is the word for every one. */
  starts_with?: string;
  looks_after?: string[];
  workers?: string[];
  cloud?: string[];
  cloud_rule?: string;
  instructions?: string;
  tot?: string;
  /** `clear`: summary lines, as the summary has them. */
  lines?: string[];
}

export interface CoordinatorManageDeps {
  routes: Pick<InboxCoordinatorRoutes, "make" | "press">;
  /** The window's Rename of its chat: the thread's name and the coordinator's. */
  rename: (threadId: string, name: string) => void;
  /** The computers "Looks after" lists: this one first. */
  computers: () => Promise<CoordinatorComputersWire["computers"]>;
  /** New coordinator's Send with a new agent, its first message marked as the asking agent's. */
  start: (body: Record<string, unknown>, note: NonNullable<InboxMessage["coordinator_note"]>) => Promise<{ thread_id: string; coordinator?: InboxCoordinator; coordinator_error?: string }>;
  offered: (agent: string) => boolean;
  trusts: (agent: string, folder: string) => boolean | null;
  /** Asked from a linked computer: an agent that keeps no list of trusted folders starts only in a project of this Inbox. */
  fromLinked: { keepsTrust: (agent: string) => boolean; projectRootOf: (folder: string) => Promise<string | null>; projects: () => readonly { root: string }[] };
  launchOn: () => boolean;
  home: string;
  key: () => string;
}

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });
const isAll = (names: readonly string[]) => names.length === 1 && names[0]!.trim().toLowerCase() === "all";
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

type Computer = CoordinatorComputersWire["computers"][number];

/** "ledger on Mini": the computer named after the last " on " when there is one of that name, else this one. */
function placed(computers: readonly Computer[], said: string): { name: string; computer: Computer } {
  const at = said.toLowerCase().lastIndexOf(" on ");
  const there = at > 0 ? computers.filter((c) => c.machine === said.slice(at + 4).trim() || c.name.toLowerCase() === said.slice(at + 4).trim().toLowerCase()) : [];
  if (there.length > 1) throw new InboxError("computer_not_found", `More than one computer is named ${ghostQuoted(said.slice(at + 4).trim())}. Give its id: ${there.map((c) => c.machine).join(", ")}.`);
  return there[0] ? { name: said.slice(0, at).trim(), computer: there[0] } : { name: said.trim(), computer: computers[0]! };
}

function projectOf(computers: readonly Computer[], said: string): { id: string; name: string; computer: Computer } {
  const { name, computer } = placed(computers, said);
  // A project here may have " on " in its own name.
  const whole = name === said.trim() ? [] : computers[0]!.projects.filter((p) => p.name.toLowerCase() === said.trim().toLowerCase());
  const found = computer.projects.filter((p) => p.id === name || p.name.toLowerCase() === name.toLowerCase());
  if (whole.length && found.length) throw new InboxError("project_not_found", `${ghostQuoted(said.trim())} is a project on ${computers[0]!.name}, and ${ghostQuoted(name)} is one on ${computer.name}. Give the id: ${[...whole, ...found].map((p) => `${p.id} (${p.root})`).join(", ")}.`);
  if (whole.length === 1) return { id: whole[0]!.id, name: whole[0]!.name, computer: computers[0]! };
  if (found.length === 1) return { id: found[0]!.id, name: found[0]!.name, computer };
  if (computer.away) throw new InboxError("machine_offline", `${computer.name} cannot be reached, so its projects are not known now.`);
  throw new InboxError("project_not_found", found.length ? `More than one project on ${computer.name} is named ${ghostQuoted(name)}. Give its id: ${found.map((p) => `${p.id} (${p.root})`).join(", ")}.` : `No project on ${computer.name} is named ${ghostQuoted(name)}. There: ${computer.projects.map((p) => p.name).join(", ") || "none"}.`);
}

export function createCoordinatorManage(deps: CoordinatorManageDeps) {
  const agentOf = (kind: string): string => {
    const startable = coordinatorStartAgents(deps.offered);
    const agent = kind.trim().toLowerCase();
    if (!startable.includes(agent)) throw bad("agent", `one of ${startable.join(", ")}.`);
    return agent;
  };

  const make = async (ask: CoordinatorManageAsk, by: { session: string; name: string; host: string | null }, linked = false) => {
    if (ask.thread !== undefined) {
      const made = deps.routes.make({ thread_id: ask.thread, ...(ask.name !== undefined ? { name: ask.name } : {}) }, [], by.name);
      // The coordinator has the name already; its chat takes it too, unless another thread of the project has it.
      if (ask.name?.trim()) {
        try {
          deps.rename(made.thread_id, ask.name);
        } catch (error) {
          if (!(error instanceof InboxError)) throw error;
        }
      }
      return made;
    }
    const name = cleanLine(ask.name, COORDINATOR_RUN_LIMITS.name);
    if (!name) throw bad("name", "a short name the person will know it by.");
    const body = cleanLines(ask.body, COORDINATOR_RUN_LIMITS.body);
    if (!body) throw bad("body", "its first words: what the person wants it to look after.");
    if (!deps.launchOn()) throw new InboxError("launch_off", "Starting agents from the Inbox is off. The person turns it on in Settings → Agents.");
    if (ask.agent === undefined) throw bad("agent", `which agent it is: ${coordinatorStartAgents(deps.offered).join(", ")}.`);
    const agent = agentOf(ask.agent);
    if ((ask.project === undefined) === (ask.folder === undefined)) throw bad("project", "where its agent runs: a project (--project) or a folder (--folder), one of them.");
    let launch: Record<string, unknown>;
    let folder: string;
    if (ask.project !== undefined) {
      const [here] = await deps.computers();
      const found = projectOf([here!], ask.project);
      launch = { agent, project_id: found.id };
      folder = real(here!.projects.find((p) => p.id === found.id)!.root);
    } else {
      const typed = ask.folder!.trim();
      folder = real(typed === "~" ? deps.home : typed.startsWith("~/") ? `${deps.home}/${typed.slice(2)}` : typed);
      launch = { agent, folder };
    }
    // Only the person trusts a folder, as for a coordinator's own start.
    if (deps.trusts(agent, folder) === false) throw new InboxError("folder_untrusted", `${agent} does not trust ${ask.project ?? ask.folder} yet. Only the person can trust a folder: ask them to start one thread there from New message.`);
    if (linked && !deps.fromLinked.keepsTrust(agent)) {
      const root = real((await deps.fromLinked.projectRootOf(folder).catch(() => null)) ?? folder);
      if (!deps.fromLinked.projects().some((p) => real(p.root) === root)) throw new InboxError("folder_untrusted", `${ask.project ?? ask.folder} is not in a project this computer's Inbox has, and from another computer ${agent} starts only in one. Name one with --project, or ask the person to start one thread there from New message.`);
    }
    for (const field of ["model", "effort"] as const) if (ask[field]?.trim()) launch[field] = ask[field]!.trim();
    const sent = await deps.start(
      { to: { launch }, body, thread_name: name, idempotency_key: deps.key(), coordinator: { looks_after: "all", welcome: {} } },
      { coordinator: by.session, name: by.name, host: by.host, kind: "made" },
    );
    if (!sent.coordinator) throw new InboxError("not_a_chat", `The chat was started (${sent.thread_id}), but it is no coordinator: ${sent.coordinator_error ?? "it was refused"}`);
    return sent.coordinator;
  };

  /** The settings press' patch for the names given; what the words leave out stays. */
  const settingsOf = async (ask: CoordinatorManageAsk, c: InboxCoordinator): Promise<Partial<InboxCoordinatorSettings>> => {
    const patch: Record<string, unknown> = {};
    if (ask.starts_with !== undefined) patch.starts_with = ask.starts_with.trim().toLowerCase() === "any" ? null : agentOf(ask.starts_with);
    if (ask.cloud !== undefined || ask.cloud_rule !== undefined) {
      const now = coordinatorSettings(c).cloud ?? { providers: ["boat", "conductor"], rule: "" };
      const providers = ask.cloud === undefined ? now.providers : ask.cloud.map((one) => one.trim().toLowerCase()).filter((one) => one !== "none");
      patch.cloud = ask.cloud !== undefined && isAll(ask.cloud) && ask.cloud_rule === undefined && !now.rule ? null : { providers: ask.cloud !== undefined && isAll(ask.cloud) ? ["boat", "conductor"] : providers, rule: ask.cloud_rule ?? now.rule };
    }
    if (ask.workers !== undefined && isAll(ask.workers)) patch.workers = null;
    if (ask.looks_after !== undefined && isAll(ask.looks_after)) {
      patch.looks_after = "all";
      // As the window's All projects: the folders it could open stay open to it.
      const now = coordinatorSettings(c).looks_after;
      if (now !== "all") patch.opens = now;
    }
    const [workers, projects] = [patch.workers === undefined ? ask.workers : undefined, patch.looks_after === undefined ? ask.looks_after : undefined];
    if (workers || projects) {
      const computers = await deps.computers();
      if (workers) patch.workers = workers.map((said) => ((one) => ({ machine: one.computer.machine, agent: one.name.toLowerCase() }))(placed(computers, said)));
      if (projects) {
        const found = projects.map((said) => projectOf(computers, said));
        const own = found.filter((p) => p.computer === computers[0]);
        if (!own.length) throw bad("looks_after", `name at least one project on ${computers[0]!.name}, the coordinator's own computer, or all.`);
        patch.looks_after = own.map((p) => p.id);
        patch.linked = found.filter((p) => p.computer !== computers[0]).map((p) => ({ machine: p.computer.machine, project: p.id, name: p.name, computer: p.computer.name }));
      }
    }
    return patch as Partial<InboxCoordinatorSettings>;
  };

  const set = async (ask: CoordinatorManageAsk, c: InboxCoordinator): Promise<{ c: InboxCoordinator; did: string }> => {
    // Everything that can be refused is, before anything is saved.
    const tot = ask.tot?.trim().toLowerCase();
    if (tot !== undefined && tot !== "auto" && !isCoordinatorTot(tot)) throw bad("tot", `auto, or one of ${COORDINATOR_TOTS.join(", ")}.`);
    if (ask.name !== undefined && !ask.name.trim()) throw bad("name", "its new name.");
    const settings = await settingsOf(ask, c);
    const instructions = ask.instructions === undefined ? undefined : ask.instructions.trim() || null;
    for (const checked of [settingsPatchOf(settings), instructions === undefined ? null : coordinatorInstructionsOf(instructions)]) if (isFieldRefusal(checked)) throw new InboxError("validation_error", checked.message, { field: checked.field });
    const did: string[] = [];
    if (ask.name !== undefined) {
      deps.rename(c.thread_id, ask.name);
      did.push(`name: ${cleanLine(ask.name, COORDINATOR_RUN_LIMITS.name)}`);
    }
    if (Object.keys(settings).length || instructions !== undefined) {
      await deps.routes.press(c.id, "settings", { settings, ...(instructions !== undefined ? { instructions } : {}) });
      if (ask.starts_with !== undefined) did.push(`starts new threads with: ${settings.starts_with ?? "its own choice"}`);
      if (ask.looks_after !== undefined) did.push(`looks after: ${ask.looks_after.join(", ")}`);
      if (ask.workers !== undefined) did.push(`workers: ${ask.workers.join(", ")}`);
      if (ask.cloud !== undefined) did.push(`cloud: ${ask.cloud.join(", ")}`);
      if (ask.cloud_rule !== undefined) did.push("the rule for cloud agents");
      if (instructions !== undefined) did.push(instructions ? "the person's instructions" : "no instructions");
    }
    if (tot !== undefined) {
      await deps.routes.press(c.id, "tot", { tot: tot === "auto" ? null : tot });
      did.push(`face: ${tot}`);
    }
    if (!did.length) throw bad("set", "nothing to change was given.");
    return { c, did: `Changed ${did.join("; ")}` };
  };

  /** `did`: what its activity says. `last`: it is over with this command, so the activity is written first. */
  const on = async (ask: CoordinatorManageAsk, c: InboxCoordinator): Promise<{ text: string; did: string }> => {
    if (ask.verb === "set") return set(ask, c).then(({ did }) => ({ text: `${did}. Its agent is told what it works by.`, did }));
    if (ask.verb === "switch") {
      if ([ask.agent !== undefined, ask.to !== undefined, ask.cancel === true].filter(Boolean).length !== 1) throw bad("agent", "a new agent (--agent), one already running (--to), or --cancel: one of them.");
      if (ask.cancel) {
        await deps.routes.press(c.id, "switch", { cancel: true });
        return { text: "The switch under way, if any, is cancelled: its agent stays.", did: "Cancelled a switch to another agent" };
      }
      const key = deps.key();
      const agent = ask.agent === undefined ? null : agentOf(ask.agent);
      await deps.routes.press(c.id, "switch", agent ? { launch: { agent, ...(ask.model?.trim() ? { model: ask.model.trim() } : {}), ...(ask.effort?.trim() ? { effort: ask.effort.trim() } : {}) }, idempotency_key: key } : { session: ask.to, idempotency_key: key });
      return agent
        ? { text: `Starting ${agent}. It takes the coordinator over once it has read its first message; until then the agent it has stays. How far it is: plannotator inbox coordinators ${c.id}`, did: `Asked for another agent: ${agent}` }
        : { text: "The coordinator is that agent's now. It is told to catch up.", did: "Gave it to another running agent" };
    }
    if (ask.verb === "wake") {
      await deps.routes.press(c.id, "restart", {});
      return { text: "Starting its agent again.", did: "Started its agent again" };
    }
    if (ask.verb === "clear") {
      const has = summaryLinesShown(c.summary, c.cleared).map((line) => line.trim());
      const missing = (ask.lines ?? []).find((line) => !has.includes(line.trim()));
      if (missing !== undefined || !ask.lines?.length) throw bad("lines", `lines of its summary, as they are: ${has.map((line) => ghostQuoted(line)).join(", ") || "it has none"}.`);
      await deps.routes.press(c.id, "clear", { lines: ask.lines.slice(0, COORDINATOR_CAPS.summary_lines) });
      return { text: `Cleared ${ask.lines.length === 1 ? "that line" : `${ask.lines.length} lines`} of its summary.`, did: `Cleared from its summary: ${ask.lines.join("; ")}` };
    }
    await deps.routes.press(c.id, "end", {});
    return { text: "Ended: it starts and wakes nothing from now on. Its threads stay, each with its own agent, and so does its chat.", did: "Ended it" };
  };

  return { make, on };
}
export type CoordinatorManage = ReturnType<typeof createCoordinatorManage>;
