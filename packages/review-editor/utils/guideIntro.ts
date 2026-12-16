import { firstRunGate } from '@plannotator/ui/utils/firstRunSeen';

// The server keeps "seen" beside the cookie (firstRunSeen.ts), so a browser without the cookie never shows it again.
const gate = firstRunGate('plannotator-guide-hint-acked', 'true');

export function needsGuideHint(): boolean {
  return !gate.seen();
}

export function markGuideHintSeen(): void {
  gate.mark();
}
