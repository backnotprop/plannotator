import { useSyncExternalStore } from 'react';
import type { InboxCardRouteTo } from '@plannotator/core/inbox-types';

/** A give this window is making, or that failed here (`why`), by the card's id. */
export interface Give {
  to: InboxCardRouteTo;
  machine: string | null;
  why: string | null;
}

let gives: ReadonlyMap<string, Give> = new Map();
const heard = new Set<() => void>();

export function setGive(id: string, give: Give | null): void {
  const next = new Map(gives);
  if (give) next.set(id, give);
  else next.delete(id);
  gives = next;
  heard.forEach((hear) => hear());
}

export const givesNow = () => gives;

export const useGives = (): ReadonlyMap<string, Give> =>
  useSyncExternalStore(
    (hear) => (heard.add(hear), () => void heard.delete(hear)),
    givesNow,
    givesNow,
  );
