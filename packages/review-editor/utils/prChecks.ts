import type { PRCheck } from '@plannotator/shared/pr-types';

/** `ERROR` is a commit status's own word for a failure; a check run never has it. */
const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR']);

export function isFailedCheck(check: PRCheck): boolean {
  return check.conclusion !== null && FAILED_CONCLUSIONS.has(check.conclusion);
}
