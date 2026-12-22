/** Settings → Agents: starting agents from New message (config.json `inboxLaunch`). Off, only `enabled` and a false `full_permissions`. */
export interface InboxLaunchSettings {
  /** "Start agents from New message": on unless config.json `inboxLaunch.enabled` is false. */
  enabled: boolean;
  /** Older Windows servers hid the switch; keep reading their answer. */
  unsupported?: boolean;
  /** When present, this machine supports only these new launch agents. */
  supported_agents?: string[];
  /**
   * "Start new sessions with full permissions", one switch for every agent New message starts that can run without
   * asking: Claude Code in bypass mode (otherwise its own default mode or auto mode), Codex with approvals never and no
   * sandbox, OpenCode's asks allowed once, Oh My Pi in yolo mode. Pi never asks; T3 Code and Orca use their own setting.
   * Never set, it shows what Claude Code follows (`follows`); the other agents ask first until the person sets it.
   */
  full_permissions: boolean;
  /** Never set by the person, and on because their Claude settings (`claude`) or their shell (`shell`) run Claude in bypass mode. */
  follows?: 'claude' | 'shell' | null;
  /** A launch starts in the person's own Claude default mode (not auto). */
  own_mode?: boolean;
  /** Full permissions wanted, but Claude Code's bypass notice is not accepted on this computer: a launch starts without them. */
  needs_consent?: boolean;
  /** Full permissions wanted, but Claude Code's own settings turn bypass mode off: a launch starts without them. */
  bypass_off?: boolean;
  /** Where new scratch folders go (absolute), and as shown (`~/…`). Absent from an older Inbox. */
  scratch_dir?: string;
  scratch_dir_shown?: string;
  /** Only the path: the file may hold a secret. */
  settings_file?: string | null;
  settings_file_shown?: string;
}
