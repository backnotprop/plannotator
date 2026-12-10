/**
 * A start by a service manager that finds another Inbox already serving this data dir.
 *
 * `plannotator inbox` exits 0 when an Inbox already runs (it hands over to that one). Under a systemd unit with
 * `Restart=`, that exit is a restart a few seconds later, for as long as the other Inbox lives: thousands of starts a
 * day, each one asking that Inbox to publish on the tailnet and connect agents again. A start systemd made
 * (`INVOCATION_ID`, which systemd sets for every unit it runs) instead stays until that Inbox exits, then exits 1, so
 * the unit's next start is the one that serves. A start from a shell or an agent is unchanged.
 */
import { isPidAlive } from "@plannotator/shared/inbox/registry";

/** Whether systemd started this process as a unit. */
export function startedBySystemd(env: NodeJS.ProcessEnv): boolean {
  return typeof env.INVOCATION_ID === "string" && env.INVOCATION_ID !== "";
}

export function inboxServiceWaitWords(pid: number): string {
  return `Another Plannotator Inbox (pid ${pid}) already serves this data dir. This service waits for it to exit, then starts the Inbox itself. To hand over now, stop that process (kill ${pid}).\n`;
}

/** Resolves once `pid` is gone, looked at every `everyMs`. */
export async function waitWhileAlive(pid: number, everyMs = 5_000, alive: (pid: number) => boolean = isPidAlive): Promise<void> {
  while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, everyMs));
}
