/** Settings → Capabilities → Experimental: each feature's switch, and whether the env var decides it. */
export interface InboxExperimentalSettings {
  /** Decision mode's old place, kept for an older window; read `SettingsModel.decision_mode`. */
  decision_mode?: { on: boolean; env: boolean | null };
  /** Grid (approval "inbox-agent-grid"), Swarm (swarm/swarmOn.ts), Work and decisions (threadPane/threadPaneOn.ts), Coordinator and the Inbox assistant (each sent only while on by an older Inbox), Several accounts (components/AccountsSwitchRow.tsx); each absent from an older Inbox. */
  grid?: { on: boolean; env: boolean | null }; swarm?: { on: boolean; env: boolean | null }; thread_pane?: { on: boolean; env: boolean | null }; coordinator?: { on: boolean; env: boolean | null }; super?: { on: boolean; env: boolean | null; login?: 'added' | 'unavailable' }; assistant?: { on: boolean; env: boolean | null }; accounts?: { on: boolean; env: boolean | null };
  /** Agents in the cloud (cloud/cloudAgentsOn.ts): sent only while on. */
  cloud_agents?: { on: boolean; env: boolean | null };
  /** A Claude Code session's subagents (inbox-subagents.md): hidden; sent only while on. */
  subagents?: { on: boolean; env: boolean | null };
}
