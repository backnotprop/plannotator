import type { InboxArtifactType } from '@plannotator/core/inbox-artifact-pins';
import { backBy, backTo } from '../history';
import { readRoute, type Route } from './route';

const PLACE = 'ibWall';
const FROM = 'ibWallFrom';
const DEPTH = 'ibWallDepth';
const WALL = /^#artifacts(=pinned)?$/;

export interface WallPlace {
  type: InboxArtifactType | null;
  archived: boolean;
  shown: number;
  top: number;
  key: string;
}

function wallEntry(): { from: string; depth: number } | null {
  const state = window.history.state as Record<string, unknown> | null;
  if (typeof state?.ibFrom === 'string' && WALL.test(state.ibFrom)) return { from: state.ibFrom, depth: 1 };
  const from = state?.[FROM];
  const depth = state?.[DEPTH];
  return typeof from === 'string' && WALL.test(from) && typeof depth === 'number' && Number.isInteger(depth) && depth > 1 ? { from, depth } : null;
}

export function openedFromWall(): string | null {
  return wallEntry()?.from ?? null;
}

const inFile = (route: Route) => !!route.thread && (!!route.file || !!route.guide);

export function wallMarkFor(next: Route): Record<string, unknown> | undefined {
  const now = readRoute();
  const entry = wallEntry();
  if (!entry || next.artifacts || !inFile(now) || !inFile(next) || next.thread !== now.thread) return undefined;
  return { [FROM]: entry.from, [DEPTH]: entry.depth + 1 };
}

export function closeToWall(route: Route): boolean {
  const entry = wallEntry();
  if (!entry || !inFile(readRoute()) || route.file || route.guide) return false;
  return entry.depth === 1 ? backTo(entry.from) : backBy(entry.depth);
}

export function keepWallPlace(place: WallPlace): void {
  window.history.replaceState({ ...window.history.state, [PLACE]: place }, '', window.location.href);
}

export function wallPlace(): WallPlace | null {
  const place = (window.history.state as Record<string, unknown> | null)?.[PLACE] as WallPlace | undefined;
  return place && typeof place.key === 'string' && typeof place.top === 'number' && typeof place.shown === 'number' ? place : null;
}
