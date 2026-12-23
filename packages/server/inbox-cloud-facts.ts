/**
 * What is known of an agent in the cloud without asking it or anyone (docs/agent-guides/inbox-launch.md, "What is known
 * of it"): whether its machine is awake and since when, how full its conversation is, which of its commits came back.
 * All of it comes with messages that arrive anyway: boat's answers to the Inbox's own calls are read as they pass by
 * (`heard`), an agent says its size with its turns, and its work is counted as it goes into the folder. So an idle agent
 * costs no call, no timer and no write, and nothing here ever asks boat.
 *
 * boat does not say when a machine falls asleep. The Inbox sets that time itself after every turn, so from then on it
 * reads asleep by the clock (`reckoned`), until something is heard of it again.
 *
 * Kept in the launch's folder (`cloud.json`), so the next Inbox knows it too: written when a machine's state changes,
 * at a turn's end and when commits came, never as a turn goes on.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxCloudFacts } from "@plannotator/core/inbox-types";
import { cloudLoadChecked } from "@plannotator/shared/inbox/cloud-facts";
import { writeAgentFileAtomic } from "./agent-files";
import type { BoatFetch } from "./inbox-boat-machine";

const FILE = "cloud.json";
/** How long a machine's load is worth saying. */
const LOAD_KEPT_MS = 10 * 60_000;
type MachineState = NonNullable<InboxCloudFacts["machine"]>["state"];

interface Kept {
  machine?: { id: string; state: MachineState; since: string; /** When it falls asleep unless something is asked of it. */ sleeps_at?: string | null };
  conversation?: NonNullable<InboxCloudFacts["conversation"]>;
  work?: { commits: number; last_at: string };
  /** Of the machine it has. */
  cost?: { id: string } & NonNullable<InboxCloudFacts["cost"]>;
}

export interface CloudFacts {
  /** `launchId` works on `machine` now: what is heard of that one is its. */
  placed(launchId: string, machine: string): void;
  /** boat's calls, with the machines' states in their answers read on the way. */
  heard(fetch: BoatFetch): BoatFetch;
  /** How many tokens the agent's conversation holds. `ended`: its turn did, so it is kept. */
  conversation(launchId: string, size: { tokens: number; window: number | null }, ended: boolean): void;
  /** Its turn ended: the size it said last is kept. */
  turnEnded(launchId: string): void;
  came(launchId: string, commits: number): void;
  /** As it is known now; null: nothing is. */
  of(launchId: string): InboxCloudFacts | null;
}

const STATES: Record<string, MachineState> = {
  init: "waking", provisioning: "waking", provisioned: "waking", cloning: "waking",
  ready: "awake", idle: "awake", running: "awake",
  archiving: "asleep", archived: "asleep",
  error: "gone", cancelled: "gone",
};
const iso = (at: number) => new Date(at).toISOString();
const time = (value: unknown): string | null => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);

export function createCloudFacts(options: { launchDir: (id: string) => string; now?: () => number }): CloudFacts {
  const now = options.now ?? Date.now;
  const all = new Map<string, Kept>();
  const launchOn = new Map<string, string>();
  const keptOf = (id: string): Kept => {
    let kept = all.get(id);
    if (!kept) {
      const file = join(options.launchDir(id), FILE);
      try {
        kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Kept) : {};
      } catch {
        kept = {};
      }
      all.set(id, kept);
    }
    return kept;
  };
  /** Only notes: a turn's end, a landing or an answer from boat never fails for them. Not written, the next change writes it. */
  const save = (id: string) => {
    try {
      // A launch that was deleted meanwhile has no folder any more: nothing is kept of it.
      if (existsSync(options.launchDir(id))) writeAgentFileAtomic(join(options.launchDir(id), FILE), JSON.stringify(keptOf(id)), 0o600);
      else all.delete(id);
    } catch {
      // The disk is full, or the folder can't be written: known in memory alone.
    }
  };

  /** When the newest answer about each machine was asked for: one asked for before that, and answered later, is old. */
  const newest = new Map<string, number>();
  const machine = (id: string, state: MachineState, asked: number, said: { since?: string | null; sleeps_at?: string | null } = {}) => {
    const launch = launchOn.get(id);
    if (!launch || asked < (newest.get(id) ?? 0)) return;
    newest.set(id, asked);
    const kept = keptOf(launch);
    const had = kept.machine?.id === id ? kept.machine : null;
    // It slept by the clock until now: this is a new spell awake, and that time is over.
    const slept = had?.state === "awake" && !!had.sleeps_at && Date.parse(had.sleeps_at) <= now();
    const sleeps_at = state === "awake" ? (said.sleeps_at === undefined ? (slept ? null : (had?.sleeps_at ?? null)) : said.sleeps_at) : null;
    const same = had?.state === state && !slept;
    kept.machine = { id, state, since: said.since ?? (same ? had.since : iso(now())), sleeps_at };
    if (!same || had.sleeps_at !== sleeps_at) save(launch);
  };
  /** One machine as boat describes it (`GET /sandboxes/<id>`, and each of a list). */
  const described = (one: { id?: unknown; state?: unknown; stoppedAt?: unknown; archiveAfter?: unknown; cost?: { dollars?: unknown; since?: unknown } } | null | undefined, asked: number) => {
    const state = STATES[String(one?.state)];
    if (typeof one?.id !== "string" || !state) return;
    const launch = launchOn.get(one.id);
    const since = time(one.cost?.since);
    // No write of its own, as it changes with every look: it goes along with the next one.
    if (launch && since && typeof one.cost?.dollars === "number") keptOf(launch).cost = { id: one.id, dollars: one.cost.dollars, since, at: iso(now()) };
    const ends = time(one.archiveAfter);
    machine(one.id, state, asked, { ...(state === "asleep" ? { since: time(one.stoppedAt) } : {}), ...(ends ? { sleeps_at: ends } : {}) });
  };

  /** By launch, in memory alone: asked for one agent at a time, and old soon. */
  const loads = new Map<string, { id: string; load: NonNullable<InboxCloudFacts["load"]> }>();
  /** `GET /sandboxes/<id>/metrics`: its newest sample. */
  const measured = (id: string, said: { current?: any; processes?: any }) => {
    const launch = launchOn.get(id);
    const c = said.current;
    if (!launch || !Number.isFinite(c?.ts)) return;
    const programs = (Array.isArray(said.processes) ? said.processes : []).map((p) => ({ name: p?.name, cpu: p?.cpuPercent, memory_mb: p?.memoryMB }));
    const load = cloudLoadChecked({ at: iso(c.ts), cpu: c.cpuPct, memory: c.memPct, memory_mb: c.memTotalMB, disk: c.diskPct, disk_gb: c.diskTotalGB, programs });
    if (load) loads.set(launch, { id, load });
  };

  return {
    placed(launchId, id) {
      // A late answer about a machine it had before says nothing of it.
      for (const [other, launch] of launchOn) if (launch === launchId && other !== id) (launchOn.delete(other), newest.delete(other));
      launchOn.set(id, launchId);
    },
    heard: (fetch) => async (url, init) => {
      const path = /\/api\/v1\/sandboxes(?:\/(\w+)(\/metrics)?)?(\?.*)?$/.exec(url);
      const asked = now();
      const res = await fetch(url, init);
      if (!path || !["GET", "PATCH"].includes(init.method ?? "GET")) return res;
      try {
        const id = path[1];
        if (id && path[2]) {
          if (res.ok) measured(id, (await res.clone().json()) as object);
        } else if (init.method === "PATCH") {
          const ttl = (JSON.parse(String(init.body)) as { ttlSeconds?: unknown }).ttlSeconds;
          if (id && res.ok && typeof ttl === "number") machine(id, "awake", asked, { sleeps_at: iso(now() + ttl * 1000) });
        } else if (id && res.status === 404) machine(id, "gone", asked);
        else if (res.ok) {
          const said = (await res.clone().json()) as { sandbox?: object; sandboxes?: object[] };
          if (id) described({ id, ...said.sandbox }, asked);
          else for (const one of said.sandboxes ?? []) described(one, asked);
        }
      } catch {
        // Not read: the answer is its caller's either way.
      }
      return res;
    },
    conversation(launchId, size, ended) {
      if (!Number.isFinite(size.tokens) || size.tokens <= 0) return;
      keptOf(launchId).conversation = { ...size, at: iso(now()) };
      if (ended) save(launchId);
    },
    turnEnded(launchId) {
      if (keptOf(launchId).conversation) save(launchId);
    },
    came(launchId, commits) {
      if (commits <= 0) return;
      const kept = keptOf(launchId);
      kept.work = { commits: (kept.work?.commits ?? 0) + commits, last_at: iso(now()) };
      save(launchId);
    },
    of(launchId) {
      const { machine: m, conversation, work, cost } = keptOf(launchId);
      const asleep = m?.state === "awake" && !!m.sleeps_at && Date.parse(m.sleeps_at) <= now();
      const l = loads.get(launchId);
      const busy = l && l.id === m?.id && m.state === "awake" && !asleep && now() - Date.parse(l.load.at) < LOAD_KEPT_MS;
      if (l && !busy) loads.delete(launchId);
      const facts: InboxCloudFacts = {
        ...(m ? { machine: asleep ? { state: "asleep" as const, since: m.sleeps_at!, reckoned: true as const } : { state: m.state, since: m.since } } : {}),
        ...(conversation ? { conversation } : {}),
        ...(work ? { work } : {}),
        ...(cost && cost.id === m?.id ? { cost: { dollars: cost.dollars, since: cost.since, at: cost.at } } : {}),
        ...(busy ? { load: l.load } : {}),
      };
      return Object.keys(facts).length > 0 ? facts : null;
    },
  };
}
