import { useState, useCallback, useEffect, useMemo } from 'react';
import { getItem, setItem } from '../utils/storage';
import { keptFirstRunSeen, keepFirstRunSeen } from '../utils/firstRunSeen';
import type { UpdateAction, UpdateAdvert, UpdateCheckFailingAdvert } from '../utils/updateNotice';

declare const __APP_VERSION__: string;

export interface FeatureHighlight {
  title: string;
  description: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  /** The Options dot was seen for this version (opening the menu dismisses it). */
  dismissed: boolean;
  releaseUrl: string;
  featureHighlight?: FeatureHighlight;
  /** What updating means here: `script` (Update now), `copy`, `pi`, `opencode`. */
  action?: UpdateAction;
  /** The command for this host, with the remembered install flags. */
  command?: string;
  /**
   * Checking for updates has failed for hours (no update known): the Options
   * menu says so with `command`. `updateAvailable` is false then.
   */
  checkFailing?: { since: string; error: string };
  dismiss: () => void;
}

const DISMISSED_VERSION_KEY = 'update-dismissed-version';
/** The server's copy of the dismissal (#1052, utils/firstRunSeen.ts), keyed like every other kept dialog. */
const DISMISSED_SEEN_KEY = 'plannotator-update-dismissed-version';

function sameVersion(a: string, b: string): boolean {
  return a.replace(/^v/, '') === b.replace(/^v/, '');
}

function isDismissedVersion(latestVersion: string): boolean {
  const dismissed = getItem(DISMISSED_VERSION_KEY);
  if (dismissed && sameVersion(latestVersion, dismissed)) return true;
  const kept = keptFirstRunSeen(DISMISSED_SEEN_KEY);
  return kept !== undefined && sameVersion(latestVersion, kept);
}

/**
 * The Options menu's update state, from the server's advert (`updateAvailable`
 * on /api/plan and /api/diff). The browser never asks GitHub: the machine
 * checks every few minutes (packages/shared/update-check.ts) and the server passes
 * the answer on, or nothing when update checks are off, in a dev build, or on
 * a surface with no server.
 *
 * `?preview-update=0.29.0` still simulates an update, for screenshots.
 */
export function useUpdateCheck(advert?: UpdateAdvert | null, failing?: UpdateCheckFailingAdvert | null): UpdateInfo | null {
  const preview = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const version = new URLSearchParams(window.location.search).get('preview-update');
    return version ? version.replace(/^v/, '') : null;
  }, []);
  const latestVersion = preview ?? advert?.version ?? null;
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);

  const dismiss = useCallback(() => {
    if (!latestVersion) return;
    setItem(DISMISSED_VERSION_KEY, latestVersion);
    keepFirstRunSeen(DISMISSED_SEEN_KEY, latestVersion);
    setDismissedVersion(latestVersion);
  }, [latestVersion]);

  // A dismissal from before the server kept it (cookie only): send it up once the version it names is the
  // advert's, so a browser that keeps no cookies does not bring the dot back (#1052).
  useEffect(() => {
    if (!latestVersion) return;
    const dismissed = getItem(DISMISSED_VERSION_KEY);
    if (dismissed && sameVersion(latestVersion, dismissed)) keepFirstRunSeen(DISMISSED_SEEN_KEY, latestVersion);
  }, [latestVersion]);

  if (!latestVersion) {
    if (!failing) return null;
    const current = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';
    return {
      currentVersion: current,
      latestVersion: current,
      updateAvailable: false,
      dismissed: true,
      releaseUrl: 'https://github.com/backnotprop/plannotator/releases',
      command: failing.command,
      checkFailing: { since: failing.since, error: failing.error },
      dismiss,
    };
  }
  const currentVersion = advert?.current ?? (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0');
  return {
    currentVersion,
    latestVersion,
    updateAvailable: true,
    dismissed: dismissedVersion === latestVersion || isDismissedVersion(latestVersion),
    releaseUrl: advert?.releaseUrl ?? `https://github.com/backnotprop/plannotator/releases/tag/v${latestVersion}`,
    action: advert?.action ?? 'script',
    command: advert?.command ?? 'curl -fsSL https://plannotator.ai/install.sh | bash',
    dismiss,
  };
}
