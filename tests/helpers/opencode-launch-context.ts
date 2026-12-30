import { join } from "node:path";
import { createAgentEnvironmentFor } from "../../packages/server/inbox-agents";
import type { LaunchHostContext } from "../../packages/server/inbox-launch-host";

/** What the Inbox gives the OpenCode launch host, for a scratch data dir and home: `env` is the login env. */
export function openCodeLaunchContext(o: { dataDir: string; home: string; launches: string; env: Record<string, string> }): LaunchHostContext {
  return {
    dataDir: o.dataDir,
    homeDir: o.home,
    platform: process.platform,
    selfCommand: ["plannotator"],
    ownEnv: () => o.env,
    environment: async () => createAgentEnvironmentFor({ platform: process.platform, homeDir: o.home, env: o.env }),
    shell: () => null,
    loginEnv: async () => o.env,
    launchDir: (id: string) => join(o.launches, id),
    startLog: () => {},
    displayFolder: (p: string) => p,
    bridge: { runStateOf: () => null },
    log: () => {},
  } as unknown as LaunchHostContext;
}
