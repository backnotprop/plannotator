/**
 * A settings read never undoes a newer switch position. A switch is flipped at once and saved by
 * `POST /api/inbox/settings` (data/actions/settings.ts `settingsSaver`); a flip made elsewhere (another window, an
 * agent, a linked computer) comes as an event frame (`event: capabilities`); and the window also reads all its settings
 * again at certain moments (a stream connect, Settings opening, a rows or status frame) and takes the answer whole. A
 * read the Inbox answered before it took a flip, landing after the flip reached the window, put the switch back where
 * it was while the Inbox held the new position: the person saw it flip back, and their next press sent the wrong value.
 *
 * Every settings save goes through `api.ts` `post` (`settingsSave` here), every frame that carries a switch through
 * eventFrames.ts (`settingsHeard` here), and every settings read through `inboxApi.settings` (`settingsRead` here). A
 * read overlapped by either (a save on its way when the read was asked, or a save sent or a frame heard before its
 * answer came) may hold the old value of any key, so its answer is set aside whole and the settings are read once more,
 * after the saves on their way have answered. That read is newer than all of them, so it is right for every key
 * without knowing which keys each save or frame touched. A read nothing overlapped is taken as it is, as before.
 */
import { inboxUrl } from '../inboxUrl';

/** Settings saves sent and not answered yet. */
let onTheWay = 0;
/** One more each time a settings save is sent or a frame carrying a switch is heard. */
let turn = 0;
/** Reads waiting for the saves on their way to answer. */
let waiting: (() => void)[] = [];

/** A frame carrying a switch's new position reached the window: a read asked before it may hold the old one. */
export function settingsHeard(): void {
  turn += 1;
}

/** `post`'s request: counted while on its way when it is a settings save, as it is otherwise. */
export function settingsSave<T>(path: string, send: () => Promise<T>): Promise<T> {
  if (path.split('?')[0] !== inboxUrl('/settings')) return send();
  onTheWay += 1;
  turn += 1;
  const answered = () => {
    onTheWay -= 1;
    if (onTheWay > 0) return;
    const wake = waiting;
    waiting = [];
    for (const read of wake) read();
  };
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

/** The settings, from a read nothing newer overlapped. */
export async function settingsRead<T>(read: () => Promise<T>): Promise<T> {
  const asked = turn;
  const overlapped = onTheWay > 0;
  const answer = await read();
  if (!overlapped && asked === turn) return answer;
  if (onTheWay > 0) await new Promise<void>((wake) => waiting.push(wake));
  return settingsRead(read);
}
