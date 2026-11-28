import type { InboxArtifactType } from '@plannotator/core/inbox-artifact-pins';
import { backTo } from '../history';
import { readRoute, type Route } from './route';

const PLACE = 'ibWall';

export interface WallPlace {
  type: InboxArtifactType | null;
  archived: boolean;
  shown: number;
  top: number;
  key: string;
}

export function openedFromWall(): string | null {
  const from = (window.history.state as { ibFrom?: unknown } | null)?.ibFrom;
  return typeof from === 'string' && /^#artifacts(=pinned)?$/.test(from) ? from : null;
}

export function closeToWall(route: Route): boolean {
  const now = readRoute();
  const from = openedFromWall();
  return !!now.thread && (!!now.file || !!now.guide) && !route.file && !route.guide && from !== null && backTo(from);
}

export function keepWallPlace(place: WallPlace): void {
  window.history.replaceState({ ...window.history.state, [PLACE]: place }, '', window.location.href);
}

export function wallPlace(): WallPlace | null {
  const place = (window.history.state as Record<string, unknown> | null)?.[PLACE] as WallPlace | undefined;
  return place && typeof place.key === 'string' && typeof place.top === 'number' && typeof place.shown === 'number' ? place : null;
}
