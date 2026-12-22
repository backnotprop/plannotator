/**
 * A settings read never undoes a newer switch position. A switch is flipped at once and saved by
 * `POST /api/inbox/settings` (data/actions/settings.ts `settingsSaver`); a flip made elsewhere (another window, an
 * agent, a linked computer) comes as an event frame (`event: capabilities`, `sound`, `tailscale`); and the window also
 * reads all its settings again at certain moments (a stream connect, Settings opening, catch-up) and takes the answer
 * whole. A read the Inbox answered before it took a flip, landing after the flip reached the window, put the switch
 * back where it was while the Inbox held the new position: the person saw it flip back, and their next press sent the
 * wrong value.
 *
 * Every settings save goes through `api.ts` `post` (`settingsSave` here), every frame that carries a switch through
 * eventFrames.ts (`settingsHeard` here), and every settings read through `inboxApi.settings` (`settingsRead` here). A
 * read overlapped by either (a save on its way when the read was asked, or a save sent or a frame heard before its
 * answer came) may hold the old value of any key it touched, so its answer is set aside and the settings are read once
 * more, after the saves on their way have answered. A read nothing overlapped is taken as it is, as before.
 *
 * A read never waits for long: a save can hang (a phone changing networks, a laptop asleep mid-save) and the restart
 * catch-up waits on this read. So the wait behind saves ends after `SETTINGS_WAIT_MS`, at most `MOST_READS` reads are
 * asked, and a re-read that fails falls back to the answer set aside. Each of those takes the answer it has, with the
 * keys the overlapping saves and frames touched marked held: `settingsKept` keeps the window's own value for those (the
 * person's flip, a frame's value), so a stale answer never puts a switch back, and every other key comes from the read.
 */
import { WRITE_IDLE_MS } from '../apiWrite';
import { inboxUrl } from '../inboxUrl';

/**
 * How long a settings read waits behind saves still on their way. A local save answers in milliseconds; past this the
 * save is hung or slow (Tailscale), and waiting more changes nothing the person sees, since
 * the keys it writes are held. Short, as the restart catch-up (sessionAdopt.ts) waits on it before writes go on.
 */
export const SETTINGS_WAIT_MS = 3_000;
/** A read overlapped again and again (a frame during every read) is taken, held keys kept, at the third answer. */
export const MOST_READS = 3;

let waitMs = SETTINGS_WAIT_MS;
let outMs = WRITE_IDLE_MS;
/** Tests only: a shorter wait (and a shorter time a save counts as on its way); `null` puts the real ones back. */
export function setSettingsWaitForTests(ms: number | null, out: number | null = null): void {
  waitMs = ms ?? SETTINGS_WAIT_MS;
  outMs = out ?? WRITE_IDLE_MS;
}

/** Settings saves sent and not answered yet, with the settings keys each writes. */
const onTheWay = new Map<number, readonly string[]>();
let saves = 0;
/** One more each time a settings save is sent or a frame carrying a switch is heard. */
let turn = 0;
/** The keys touched since each read in progress was asked. */
const listening = new Set<Set<string>>();
/** Reads waiting for the saves on their way to answer. */
let waiting: (() => void)[] = [];
/** An answer taken while overlapped: the keys whose window value wins over it. */
const heldOf = new WeakMap<object, readonly string[]>();

/** A save's body keys that are not the settings answer's own. */
const KEYS_OF: Record<string, readonly string[]> = {
  update_check: ['updates'],
  auto_update: ['updates'],
  auto_reload: ['updates'],
  inbox_commands: ['updates'],
  diff_options: ['diff_options', 'diff_style'],
  reaction_change: ['reactions', 'reactions_rev'],
  rows: ['rows', 'rows_rev'],
  sidebar: ['sidebar', 'sidebar_rev'],
  full_inbox: ['full_inbox', 'code_review'],
  serverSession: [],
  idempotency_key: [],
};

function touched(keys: readonly string[]): void {
  turn += 1;
  for (const set of listening) for (const key of keys) set.add(key);
}

/** A frame carrying these settings' new values reached the window: a read asked before it may hold the old ones. */
export function settingsHeard(keys: readonly string[]): void {
  touched(keys);
}

/**
 * `post`'s request: counted while on its way when it is a settings save, as it is otherwise. A save out for the house
 * write limit stops being counted (its fetch goes on, and a late answer is taken as ever), so a hung save does not hold
 * its keys until a reload: reads take the Inbox's answer whole again, as before this wait.
 */
export function settingsSave<T>(path: string, send: () => Promise<T>, body: object = {}): Promise<T> {
  if (path.split('?')[0] !== inboxUrl('/settings')) return send();
  const keys = Object.keys(body).flatMap((key) => KEYS_OF[key] ?? [key]);
  const id = ++saves;
  onTheWay.set(id, keys);
  touched(keys);
  const answered = () => {
    clearTimeout(outFor);
    if (!onTheWay.delete(id) || onTheWay.size > 0) return;
    const wake = waiting;
    waiting = [];
    for (const read of wake) read();
  };
  const outFor = setTimeout(answered, outMs);
  let sent: Promise<T>;
  try {
    sent = send();
  } catch (cause) {
    answered();
    throw cause;
  }
  sent.then(answered, answered);
  return sent;
}

/** True once no save is on its way; false when `until` came first. */
function savesAnswered(until: number): Promise<boolean> {
  if (onTheWay.size === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting = waiting.filter((read) => read !== wake);
      resolve(false);
    }, Math.max(0, until - Date.now()));
    waiting.push(wake);
  });
}

function held<T extends object>(answer: T, keys: Set<string>): T {
  heldOf.set(answer, [...keys]);
  return answer;
}

/** The settings, from a read nothing newer overlapped, or the best answer at hand with the overlapped keys held. */
export async function settingsRead<T extends object>(read: () => Promise<T>): Promise<T> {
  const sets: Set<string>[] = [];
  let aside: { answer: T; keys: Set<string> } | null = null;
  let until: number | null = null;
  try {
    for (let reads = 1; ; reads++) {
      const keys = new Set<string>([...onTheWay.values()].flat());
      listening.add(keys);
      sets.push(keys);
      const asked = turn;
      const overlapped = onTheWay.size > 0;
      let answer: T;
      try {
        answer = await read();
      } catch (cause) {
        if (aside) return held(aside.answer, aside.keys);
        throw cause;
      }
      if (!overlapped && asked === turn) return answer;
      aside = { answer, keys };
      if (reads >= MOST_READS) return held(answer, keys);
      until ??= Date.now() + waitMs;
      if (!(await savesAnswered(until))) return held(answer, keys);
    }
  } finally {
    for (const keys of sets) listening.delete(keys);
  }
}

/** True when the window's own value of `key` wins over this answer's (a store kept outside the settings, voice.ts). */
export function settingsHolds(answer: object, key: string): boolean {
  return heldOf.get(answer)?.includes(key) === true;
}

/** A settings answer as the window takes it: the window's own value for each key the answer holds back from. */
export function settingsKept<T extends object>(current: T | null, answer: T): T {
  const keys = heldOf.get(answer);
  if (!current || !keys || keys.length === 0) return answer;
  const kept: Record<string, unknown> = { ...(answer as Record<string, unknown>) };
  for (const key of keys) if (key in current) kept[key] = (current as Record<string, unknown>)[key];
  return kept as T;
}
