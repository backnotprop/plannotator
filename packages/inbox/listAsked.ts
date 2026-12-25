/**
 * The list this window shows, chosen here only: its reads ask for it (api.ts), its event stream opens with it
 * (eventFrames.ts) and is told when it changes, on the window's report (notify.ts), and a frame of any other is not
 * taken (listRead.ts).
 *
 * Grid (approval "inbox-agent-grid"): Grid's fields (`grid=1`) only while Grid is on and its page shows (grid/gridOn.ts).
 * Otherwise the list is the one it was before Grid, byte for byte.
 */
import { listQuery } from './earlyList';

let grid = false;
/** Something draws the agents (agentsList.ts): an event that moved only them carries the list. */
let agents = false;
let told = '';
let telling = false;
const listeners = new Set<() => void>();

export const listGridAsked = (): boolean => grid;
export const listAsked = (): string => listQuery(grid);
const now = () => ({ list: listAsked(), list_agents: agents });

/** What the stream carries for this window, as its report says it. */
export function tellListAsked(): { list: string; list_agents: boolean } {
  told = JSON.stringify(now());
  return now();
}

/** A page that leaves as another comes says it once, and nothing when both ask the same. */
function changed(): void {
  if (telling) return;
  telling = true;
  queueMicrotask(() => {
    telling = false;
    if (JSON.stringify(now()) !== told) for (const listener of listeners) listener();
  });
}

export function setListGrid(on: boolean): void {
  grid = on;
  changed();
}

export function setListAgents(on: boolean): void {
  agents = on;
  changed();
}

export function onListAsked(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
