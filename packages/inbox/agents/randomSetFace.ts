/**
 * "A Pokémon" in the face picker (FaceFan.tsx, `RANDOM_CHOICE`): one press puts a random icon of the first fetchable
 * set on the agent (packages/server/inbox-icon-sets.ts, `POST icon-sets { random }`: the Inbox fetches that one icon
 * then, not before, and keeps it). The window's toast then says what the agent is now, with Another (a new roll),
 * Choose… (the Sets dialog on that set's grid, which starts its download) and Undo (the face it had before the first
 * press, exactly, so a few Anothers undo in one). Offline or blocked: the agent keeps its face and the toast says so,
 * with Try again. A linked machine's agent too: its face goes to that machine as any pick does, and that machine's
 * Inbox fetches the icon itself when it first draws it.
 *
 * The toast is the window's one toast (App.tsx, components/Toast.tsx); App hears it through `onRandomFaceNews`.
 */
import { isInboxSetFace, type InboxIconSetRandom } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { keepAgentFace, type AgentFaceRef } from './agentFaces';
import type { AgentFace } from './faceChoices';
import { getIconSet, iconSetsNow, randomIconSet, readIconSets, setFaceParts, setIconSrc } from './iconSets';

/** What the toast says after a press. */
export type RandomFaceNews =
  | { ok: true; agent: string; name: string; art: string; another: () => void; choose: () => void; undo: () => void }
  | { ok: false; set: string; again: () => void };

let listener: ((news: RandomFaceNews) => void) | null = null;
/** App's toast hears every press's news (one listener; null takes it away). */
export function onRandomFaceNews(next: ((news: RandomFaceNews) => void) | null): void {
  listener = next;
}

/** The place's label: "A Pokémon" (the set's own name). */
export const randomFaceLabel = (setName: string) => `A ${setName}`;

/**
 * Ask the Inbox for a random icon of `set` (not `not`), then keep it for the agent. Resolves to the icon kept, or null
 * when it could not be fetched (the agent keeps its face).
 */
export async function pickRandomSetFace(agent: AgentFaceRef, set: string, not?: string): Promise<InboxIconSetRandom | null> {
  try {
    const picked = await post<InboxIconSetRandom>(inboxUrl('/icon-sets'), { random: set, ...(not ? { not } : {}) });
    if (!picked || !isInboxSetFace(picked.face)) return null;
    keepAgentFace(agent, picked.face);
    return picked;
  } catch {
    return null;
  }
}

/**
 * The picker's press: a random icon now, and the toast's news. `before`: the face the agent keeps now (Undo restores
 * it); `choose`: opens the Sets dialog on the set's grid.
 */
export async function giveRandomSetFace(input: { agent: AgentFaceRef; agentName: string; before: AgentFace; choose: () => void }): Promise<void> {
  if (!iconSetsNow()) await readIconSets(false);
  const set = randomIconSet();
  if (!set) return;
  const roll = async (not?: string): Promise<void> => {
    const picked = await pickRandomSetFace(input.agent, set.id, not);
    if (!picked) {
      listener?.({ ok: false, set: set.name, again: () => void roll(not) });
      return;
    }
    const { icon } = setFaceParts(picked.face);
    listener?.({
      ok: true,
      agent: input.agentName,
      name: picked.name,
      art: setIconSrc(set.id, icon),
      another: () => void roll(icon),
      choose: () => {
        // The grid needs the set: Choose… starts its download (a set already kept, or under way, is left as it is).
        if ((iconSetsNow()?.find((s) => s.id === set.id)?.get?.state ?? 'none') === 'none') void getIconSet(set.id);
        input.choose();
      },
      undo: () => keepAgentFace(input.agent, input.before),
    });
  };
  await roll();
}
