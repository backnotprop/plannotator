/**
 * `plannotator inbox machines …` and `phones …`: the computers linked to this Inbox and the phones paired with each,
 * as Settings shows them: name, state, version and when each was last seen. Reads only: linking, unlinking, pairing,
 * removing a phone, updating a computer and renaming are the person's, in the window. Nothing printed names a
 * computer's address, a key or a token.
 */

import { baseOf, type Command, type Computer, type Ctx, localTime, plainName, refuse } from "./commands";

/** A linked computer (or this one) as every command prints it. */
export interface MachineShape {
  id: string;
  name: string;
  self: boolean;
  /** online, connecting, asleep (cannot be reached now, as the window says), needs_update (its Plannotator is too old to link) or revoked (unlinked there). */
  state: string;
  version: string | null;
  /** When it was last heard: now while online, else when it went quiet. */
  last_seen: string | null;
  /** It shows this computer's threads too. */
  both_ways: boolean;
  /** Changes kept here for it while it is asleep. */
  waiting: number;
  /** A newer Plannotator it can update to, when there is one. */
  update: string | null;
}

export interface PhoneShape {
  id: string;
  name: string;
  platform: string;
  paired_at: string;
  last_seen: string;
  app_version: string | null;
  computer: string | null;
}

type Json = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v : null);

async function machinesOf(ctx: Ctx<never>): Promise<MachineShape[]> {
  const [answer, health] = await Promise.all([ctx.read("/api/inbox/machines"), ctx.read("/api/inbox/health")]);
  const rows = answer.status === 200 && Array.isArray(answer.body?.machines) ? (answer.body.machines as Json[]) : null;
  const own = str(health.body?.version);
  // An Inbox that lists no machines (an older one, or through a pairing) is this computer alone.
  if (!rows) return [{ id: str(health.body?.machine_id) ?? "", name: "this computer", self: true, state: "online", version: own, last_seen: new Date().toISOString(), both_ways: true, waiting: 0, update: null }];
  const now = new Date().toISOString();
  return rows.map((m) => {
    // The window's word for a computer that cannot be reached now, in text and JSON alike.
    const state = str(m.state) === "offline" ? "asleep" : (str(m.state) ?? "connecting");
    const update = (m.update ?? null) as { target?: unknown } | null;
    return {
      id: str(m.id) ?? "",
      name: str(m.name) ?? str(m.id) ?? "",
      self: m.self === true,
      state,
      version: m.self === true ? own : str(m.version),
      last_seen: state === "online" ? now : str(m.since),
      both_ways: m.both_ways === true,
      waiting: typeof m.waiting === "number" ? m.waiting : 0,
      update: str(update?.target),
    };
  });
}

const STATE_WORDS: Record<string, string> = { online: "online", connecting: "connecting", asleep: "asleep", needs_update: "needs an update to link", revoked: "unlinked there" };
const when = (iso: string | null) => (iso ? localTime(iso) : "never");

/** One computer's phones, through its door for a linked one: the list, or why there is none. */
async function phonesOn(ctx: Ctx<never>, computer: Computer): Promise<PhoneShape[] | "off" | "older"> {
  if (computer.self) {
    const settings = await ctx.read("/api/inbox/settings?store=0");
    if (settings.status === 200 && settings.body?.phones !== true) return "off";
  }
  const answer = await ctx.read(`${baseOf(computer)}/devices`);
  // A door that does not know the route is an older Plannotator; one that knows it and finds no list has phones off.
  if (answer.status === 404 && !computer.self) return answer.body?.code === "device_route_not_found" ? "older" : "off";
  if (answer.status !== 200 || !Array.isArray(answer.body?.devices)) refuse("inbox_unavailable", `${computer.self ? "Plannotator Inbox" : computer.name} did not list its phones.`);
  // The same list holds the linked computers' own tokens: those are machines, not phones.
  return (answer.body!.devices as Json[])
    .filter((d) => d.platform !== "machine" && d.platform !== "agent" && !d.revoked_at)
    .map((d) => ({
      id: str(d.id) ?? "",
      name: str(d.name) ?? "",
      platform: str(d.platform) ?? "",
      paired_at: str(d.created_at) ?? "",
      last_seen: str(d.last_seen_at) ?? "",
      app_version: str((d.app as Json | null)?.app_version),
      computer: computer.self ? null : computer.name,
    }));
}

const PLATFORM: Record<string, string> = { ios: "iOS", android: "Android" };

export const MACHINE_COMMANDS: readonly Command<never>[] = [
  {
    noun: "machines",
    verb: "list",
    args: "",
    refs: 0,
    help: "This computer and every computer linked to it: name, state, Plannotator version and when each was last seen.",
    example: "list",
    check: (a) => (a.flags.has("--computer") ? "machines list takes no --computer: it lists every linked computer already." : null),
    run: async (_a, ctx) => {
      const machines = await machinesOf(ctx);
      const lines = machines.map((m) => `${plainName(m.name)}${m.self ? " (this computer)" : ""}  ${m.id}  ${STATE_WORDS[m.state] ?? m.state}  ${m.version ? `v${m.version}` : "version unknown"}  last seen ${m.self || m.state === "online" ? "now" : when(m.last_seen)}${m.update ? `  update to v${m.update}` : ""}${m.waiting ? `  ${m.waiting} kept for it` : ""}`);
      const note = machines.length === 1 ? "No other computer is linked. Linking is the person's, in Settings → Linked machines." : "Linking, unlinking and updating a computer are the person's, in Settings → Linked machines.";
      return { text: `${lines.join("\n")}\n${note}\n`, json: { machines } };
    },
  },
  {
    noun: "machines",
    verb: "outbox",
    args: "[--computer <c>]",
    refs: 0,
    help: "The changes kept here for linked computers that are asleep, which go when each is back: what, which thread, since when.",
    example: "outbox --computer Mini",
    run: async (_a, ctx) => {
      const linked = ctx.scope.filter((c) => !c.self);
      if (linked.length === 0) return { text: "Nothing is kept: no linked computer is asked.\n", json: { waiting: [] } };
      const one = linked.length === 1 && ctx.scope.length === 1 ? `?machine=${encodeURIComponent(linked[0]!.id ?? "")}` : "";
      const answer = await ctx.read(`/api/inbox/outbox${one}`);
      if (answer.status !== 200 || !Array.isArray(answer.body?.waiting)) refuse("inbox_unavailable", "Plannotator Inbox did not list what it keeps for linked computers.");
      const named = (id: unknown) => ctx.computers.find((c) => c.id === id)?.name ?? String(id);
      const waiting: HeldShape[] = (answer.body!.waiting as Json[]).map((e) => ({ computer: named(e.machine), what: whatOf(str(e.route) ?? ""), thread: str(e.thread), state: str(e.state) ?? "queued", queued_at: str(e.queued_at) ?? "" }));
      const lines = waiting.map((w) => `${plainName(w.computer ?? "")}: ${w.what}${w.thread ? ` in ${plainName(w.thread)}` : ""}  since ${when(w.queued_at)}`);
      const text = waiting.length ? `${waiting.length} kept, each goes when its computer is back:\n${lines.join("\n")}` : "Nothing is kept for a linked computer.";
      return { text: `${text}\nCancelling a kept change is the person's, in the window.\n`, json: { waiting } };
    },
  },
];

/** A change kept for a computer that is asleep, as every command prints it: what kind, about which thread, since when; never its words. */
export interface HeldShape {
  computer: string;
  what: string;
  thread: string | null;
  state: string;
  queued_at: string;
}

/** `messages/msg_…/reply` → "reply", `threads/msg_…/pin` → "pin": the route's last word, which names the press. */
const whatOf = (route: string) => route.split("/").filter((part) => !/^(msg|prj|crd|sch|att|launch|own)_/.test(part)).at(-1) ?? route;

export const PHONE_COMMANDS: readonly Command<never>[] = [
  {
    noun: "phones",
    verb: "list",
    args: "[--computer <c>]",
    refs: 0,
    help: "The phones paired with this computer's Inbox and with each linked one: name, kind, app version, when each was paired and last seen.",
    example: "list",
    run: async (_a, ctx) => {
      const phones: PhoneShape[] = [];
      const not: string[] = [];
      for (const computer of ctx.scope) {
        const where = computer.self ? "this computer" : computer.name;
        // A linked computer that does not answer is named, not fatal: this computer's own list is the command's.
        const listed = await phonesOn(ctx, computer).catch((error) => {
          if (computer.self) throw error;
          return "silent" as const;
        });
        if (listed === "off") not.push(`Phones are off on ${where} (a hidden switch): nothing to list there`);
        else if (listed === "older") not.push(`Plannotator on ${where} is too old to list its phones from another computer: update Plannotator on ${where}`);
        else if (listed === "silent") not.push(computer.online === false ? `${where} is asleep` : `${where} did not answer`);
        else phones.push(...listed);
      }
      const lines = phones.map((p) => `${plainName(p.name)}  ${p.id}  ${PLATFORM[p.platform] ?? p.platform}${p.app_version ? ` app ${p.app_version}` : ""}  paired ${when(p.paired_at)}  last seen ${when(p.last_seen)}${p.computer ? `  (on ${p.computer})` : ""}`);
      const text = [phones.length ? `${phones.length} ${phones.length === 1 ? "phone" : "phones"}:` : not.length ? "No phones listed." : "No phone is paired.", ...lines, ...not.map((o) => `${o}.`), "Pairing and removing a phone are the person's, in Settings."];
      return { text: `${text.join("\n")}\n`, json: { phones, ...(not.length ? { not_listed: not } : {}) } };
    },
  },
];
