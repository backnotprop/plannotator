import type { SwarmLiveState } from "@plannotator/shared/inbox/swarm";

type States = Map<string, ReturnType<SwarmLiveState>>;

/**
 * The swarm threads whose members' live states (working, idle) moved since the windows were last told, for `runs` on
 * `event: deliveries`: no record says so, and a window reads its open swarm thread again only when named. Holds the
 * members each thread read last gave out, for the swarm threads somebody read.
 */
export function createSwarmMoves(deps: { live: SwarmLiveState; has: (threadId: string) => boolean }) {
  const told = new Map<string, States>();
  /** Read with a state no frame has told: named next, for the windows that read it earlier. */
  const readAhead = new Set<string>();
  return {
    read(threadId: string, members: readonly { session: string }[]): void {
      const states = told.get(threadId) ?? told.set(threadId, new Map()).get(threadId)!;
      for (const { session } of members) {
        const state = deps.live({ session }, threadId);
        if (!states.has(session)) states.set(session, state);
        else if (states.get(session) !== state) readAhead.add(threadId);
      }
    },
    moved(): string[] {
      const out: string[] = [];
      for (const [threadId, states] of told) {
        if (!deps.has(threadId)) {
          told.delete(threadId);
          readAhead.delete(threadId);
          continue;
        }
        let moved = readAhead.delete(threadId);
        for (const [session, was] of states) {
          const now = deps.live({ session }, threadId);
          if (now === was) continue;
          states.set(session, now);
          moved = true;
        }
        if (moved) out.push(threadId);
      }
      return out;
    },
  };
}
