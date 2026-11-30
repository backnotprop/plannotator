/**
 * What keeps the companion's named action (`$.plannotatorRun.open`, register.ts) safe across a module reload
 * (`/reload-plugins`, the mod's own auto reload after an update). A reload replaces this module (a new global, empty
 * memory, no timers) and keeps `$.store`. Whether the engine builds `$` again, and so runs `engine.create` again, is
 * not known; if it does not, the companion still reaches the replaced module's action. So:
 *
 *  - Live mark: each module load takes a fresh token and writes it for its session at `session.start` (raised again
 *    after a reload). A replaced module's action finds another load's token for that session and opens nothing: the
 *    companion passes the call on. A session with no mark yet (just after `/clear`) counts as this load's.
 *  - Taken ids: a call this module opens at `tool.run` is noted by its `tool_use_id`, so a module loaded after it
 *    claimed the call never opens it a second time; the hook that claimed it still answers it in its own chain.
 *
 * Every read or write that fails (a `$` the engine revoked) counts as "not live" and "not taken by another"
 * respectively, and never throws.
 */

/** The part of `$.store` used here. */
export interface RunLiveStore {
  get(key: string): unknown
  set(key: string, value: unknown): unknown
}

export const STORE_RUN_LIVE = 'plannotatorRun.live'
export const STORE_RUN_TAKEN = 'plannotatorRun.taken'
const LIVE_KEEP = 50
const TAKEN_KEEP_MS = 10 * 60_000
const TAKEN_KEEP = 200

export function newModuleLoadToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

type Stamped = Record<string, { token?: unknown; at?: unknown } | number>

function recordOf(value: unknown): Stamped {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Stamped) } : {}
}

function atOf(entry: unknown): number {
  if (typeof entry === 'number') return entry
  const at = entry && typeof entry === 'object' ? (entry as { at?: unknown }).at : undefined
  return typeof at === 'number' ? at : 0
}

/** Keep the `keep` newest entries. */
function newest(record: Stamped, keep: number): Stamped {
  const entries = Object.entries(record).sort((a, b) => atOf(b[1]) - atOf(a[1]))
  return Object.fromEntries(entries.slice(0, keep))
}

/** This load is the live one for `sessionId` (session.start). */
export async function markRunLive(store: RunLiveStore, sessionId: string, token: string, now: number): Promise<void> {
  try {
    const record = recordOf(await store.get(STORE_RUN_LIVE))
    record[sessionId] = { token, at: now }
    await store.set(STORE_RUN_LIVE, newest(record, LIVE_KEEP))
  } catch {
    // Not written: no other load can be told apart from this one, which is how it was before the mark.
  }
}

/** False when another module load marked `sessionId`, or the store can't be read. */
export async function isRunLive(store: RunLiveStore, sessionId: string, token: string): Promise<boolean> {
  try {
    const entry = recordOf(await store.get(STORE_RUN_LIVE))[sessionId]
    const marked = entry && typeof entry === 'object' ? entry.token : undefined
    return marked === undefined || marked === token
  } catch {
    return false
  }
}

/** Another module load noted `id` as taken in the last ten minutes. */
export async function takenElsewhere(store: RunLiveStore, id: string, now: number): Promise<boolean> {
  try {
    const at = atOf(recordOf(await store.get(STORE_RUN_TAKEN))[id])
    return at > 0 && now - at < TAKEN_KEEP_MS
  } catch {
    return false
  }
}

/** Note `id` as taken (off the call's path; a failure is dropped). */
export async function noteTaken(store: RunLiveStore, id: string, now: number): Promise<void> {
  try {
    const record = recordOf(await store.get(STORE_RUN_TAKEN))
    for (const [key, entry] of Object.entries(record)) if (now - atOf(entry) >= TAKEN_KEEP_MS) delete record[key]
    record[id] = now
    await store.set(STORE_RUN_TAKEN, newest(record, TAKEN_KEEP))
  } catch {
    // Dropped: only a module loaded within this call's own turn would miss it.
  }
}
