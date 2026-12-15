/**
 * The Conductor workspaces no thread stands for any more (inbox-launch-conductor.ts): a start that failed or whose
 * answer was lost, a thread or an agent that was deleted. Each runs on the person's account until it is archived, so each
 * is in one small file (`<data>/inbox/conductor-left.json`) from the moment it is let go until Conductor archived it, or
 * the account that has it says there is none. Tried at once, then by one timer for all, which runs only while something
 * is left and Conductor is linked; asked again at the Inbox's start and when an account is linked.
 */
import { existsSync, readFileSync } from "node:fs";
import { writeAgentFileAtomic } from "./agent-files";
import { ConductorNotLinked, ConductorRefused, type ConductorApi, type ConductorWorkspace } from "./inbox-conductor-api";

const AGAIN_MS = [10_000, 30_000, 60_000, 300_000];
const AT_ONCE = 8;
/** How long a start with no answer may still turn into a workspace. */
const LATE_MS = 60 * 60_000;

export interface ConductorLeft {
  /** The unique name it was asked for, and when: how one whose id never came is found. */
  name: string;
  at: string;
  workspace?: string;
  /** The account it was made on; absent when it wasn't known. */
  account?: string;
}

export function conductorLeft(options: { file: string; api: ConductorApi; linked: () => boolean; now: () => number; log: (line: string) => void; againMs?: readonly number[] }) {
  const { file, api } = options;
  const againMs = options.againMs ?? AGAIN_MS;
  const all = new Map<string, ConductorLeft>();
  try {
    if (existsSync(file)) for (const one of JSON.parse(readFileSync(file, "utf8")) as ConductorLeft[]) all.set(one.name, one);
  } catch {
    options.log("Conductor: the list of workspaces to archive could not be read.");
  }
  const save = () => writeAgentFileAtomic(file, JSON.stringify([...all.values()]), 0o600);

  /** By its unique name, our account and its time; null: none. */
  const find = async (one: ConductorLeft, me: string | null): Promise<ConductorWorkspace | null> => {
    const from = Date.parse(one.at) - 5 * 60_000;
    const found = await api.workspaces({ name: one.name, since: new Date(from).toISOString(), includeArchived: true });
    return found.find((w) => w.name === one.name && Date.parse(w.createdAt) >= from && (!me || !w.creatorId || w.creatorId === me)) ?? null;
  };

  /** True once nothing of it runs. */
  const settle = async (one: ConductorLeft, me: string | null): Promise<boolean> => {
    const id = one.workspace ?? (await find(one, me))?.id;
    const here = !one.account || !me || one.account === me;
    // None of that name yet: a late answer may still make one. On another account nothing can be said of it.
    if (!id) return here && options.now() - Date.parse(one.at) > LATE_MS;
    try {
      await api.archive(id);
      return true;
    } catch (error) {
      if (!(error instanceof ConductorRefused) || error.status !== 404) throw error;
      return here && !!one.account && !(await find(one, me));
    }
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let tries = 0;
  let closed = false;
  const round = async () => {
    if (all.size === 0 || !options.linked()) return;
    const me = await api.me().then((who) => who.userId ?? null, () => null);
    const queue = [...all.values()];
    const worker = async () => {
      for (let one = queue.shift(); one && !closed; one = queue.shift()) {
        try {
          if ((await settle(one, me)) && all.get(one.name) === one) (all.delete(one.name), save());
        } catch (error) {
          if (error instanceof ConductorNotLinked) return;
          options.log(`Conductor: a workspace was not archived yet: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  };
  /** Tries every one now, then again later while any is left. */
  const settleAll = (): Promise<void> => {
    if (timer) timer = (clearTimeout(timer), null);
    return (running ??= round().finally(() => {
      running = null;
      if (closed || all.size === 0 || !options.linked()) return void (tries = 0);
      timer = setTimeout(() => void settleAll(), againMs[Math.min(tries++, againMs.length - 1)]!);
      (timer as { unref?: () => void }).unref?.();
    }));
  };

  return {
    find,
    settleAll,
    /** Written down at once, so nothing forgets them; true when all are archived already. */
    async letGo(ones: readonly ConductorLeft[]): Promise<boolean> {
      for (const one of ones) all.set(one.name, one);
      save();
      tries = 0;
      // A round under way may have passed it by.
      if (running) await running;
      await settleAll();
      return ones.every((one) => !all.has(one.name));
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
    },
  };
}
