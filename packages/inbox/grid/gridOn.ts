/**
 * Grid's switch in the window (approval "inbox-agent-grid"; Settings → Capabilities → Deprecated, off by default),
 * and the list reads Grid needs.
 *
 * Off, nothing of Grid is written: its sidebar row stays out of the cookie (sidebarLayout.ts) as the server leaves
 * it out of config.json, and no look is sent (the page is never drawn).
 *
 * Grid draws from the list the window holds, so the only reads it adds are the list's own, coalesced: when a look
 * changed anywhere (`event: grid-seen`), and, while the page shows, when a PR's checks or review changed
 * (`event: thread-pulls`, which reads no list for the rows' marks).
 */
import { useEffect, useRef } from 'react';
import type { SettingsModel } from '../api';
import { listGridAsked, setListGrid } from '../listAsked';
import { because, owedCauses, type InboxReadCause } from '../readCauses';
import { setSidebarUnsaved } from '../sidebarLayout';
import { cloudAgentsOnOf, setCloudAgentsSwitch } from '../cloud/cloudAgentsOn';
import { setSubagentsSwitch } from '../data/subagents';
import { setCoordinatorSwitch, useCoordinatorListIds } from '../coordinator/coordinatorStore';

const AGAIN_MS = 150;
const againCauses = owedCauses();
let reader: (() => unknown) | null = null;
let isOn = false;
let shown = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Whether Grid is on, from the settings read; the window's list reader for Grid's events. */
export function useGridOn(settings: Pick<SettingsModel, 'experimental'> | null, refreshList: (adopt: boolean) => unknown): boolean {
  const on = settings?.experimental?.grid?.on === true;
  setSidebarUnsaved('grid', !on);
  isOn = on;
  // The `coordinator` switch (coordinator/coordinatorStore.ts), from the same settings: off, its record is never asked for.
  const coordinatorOn = settings?.experimental?.coordinator?.on === true;
  useEffect(() => setCoordinatorSwitch(coordinatorOn), [coordinatorOn]);
  const cloudAgentsOn = cloudAgentsOnOf(settings);
  useEffect(() => setCloudAgentsSwitch(cloudAgentsOn), [cloudAgentsOn]);
  const subagentsOn = settings?.experimental?.subagents?.on === true;
  useEffect(() => setSubagentsSwitch(subagentsOn), [subagentsOn]);
  useEffect(() => {
    const read = () => refreshList(false);
    reader = read;
    askGrid();
    return () => {
      if (reader === read) reader = null;
    };
  }, [refreshList, on]);
  // An archived worker can be adopted or released without a change to the thread itself.
  const managed = useCoordinatorListIds();
  // Adoption or release can also change which agents fit under the sidebar cap.
  const previous = useRef(managed);
  useEffect(() => {
    if (coordinatorShown > 0 || previous.current !== managed) listAgain('coordinator');
    previous.current = managed;
  }, [managed]);
  return on;
}

/** The page is on screen (counted: a remount overlaps its unmount). */
export function gridShown(on: boolean): void {
  shown = Math.max(0, shown + (on ? 1 : -1));
  askGrid();
}

/**
 * The `coordinator` switch's screen is on screen (counted, as `gridShown`): its list reads threads as Grid does
 * (coordinator/useCoordinatorLines.ts), steps included, so the reads ask for Grid's fields while it shows. The server
 * answers them only while that switch is on, for this computer's own window.
 */
let coordinatorShown = 0;
export function gridAskedByCoordinator(on: boolean): void {
  coordinatorShown = Math.max(0, coordinatorShown + (on ? 1 : -1));
  askGrid();
}

/** The list reads ask for Grid's fields only while it is on and shows (or the coordinator's list shows); when they start to, the list is read again. */
function askGrid(): void {
  const ask = (isOn && shown > 0) || coordinatorShown > 0;
  if (ask === listGridAsked()) return;
  setListGrid(ask);
  // At once: the page that asked shows its counts only from this read.
  if (!ask || !reader) return;
  because('grid');
  reader();
}

/** One list read for a burst of events. */
function listAgain(cause: InboxReadCause): void {
  if (!reader) return;
  againCauses.add(cause);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    if (!reader) return;
    againCauses.due();
    reader();
  }, AGAIN_MS);
}

export function gridHeard(event: 'grid-seen' | 'thread-pulls'): void {
  if (isOn && (event === 'grid-seen' || shown > 0)) listAgain(event);
}
