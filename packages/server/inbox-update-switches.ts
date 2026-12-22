/**
 * Settings → About's switches, saved by `POST /api/inbox/settings` into config.json (the Inbox is Bun-only, so this
 * has no Pi twin):
 *  - `update_check` (`updateCheck`, PLANNOTATOR_UPDATE_CHECK): tell me when a new version is out;
 *  - `auto_update` (`autoUpdate`, PLANNOTATOR_AUTO_UPDATE): keep Plannotator up to date;
 *  - `auto_reload` (`autoReload`): Claude Code and Pi sessions reload an updated Plannotator by themselves. Both read
 *    the key at a session's start (`resolveAutoReloadEnabled` in the Claude Code mod's enabled.ts, `resolveAutoReload`
 *    in Pi), so a switch turned off here reaches every session started after it.
 *  - `inbox_commands` (`inboxCommands`, off until turned on): a slash command the person sends from the Inbox runs in
 *    Claude Code sessions here (`resolveInboxCommandsEnabled` in the mod's enabled.ts), read as `autoReload` is.
 * The first two answer their effective value and, when the env var decides, that value (`env`): the Inbox reads them
 * itself. The other two answer the config.json value alone, never the Inbox's PLANNOTATOR_AUTO_RELOAD or
 * PLANNOTATOR_INBOX_COMMANDS: each session reads those from its own environment, which the Inbox cannot see, so they
 * neither lock nor name them.
 */
import {
  loadConfig,
  parseAutoUpdateEnv,
  parseUpdateCheckEnv,
  resolveAutoReload,
  resolveAutoUpdate,
  resolveInboxCommands,
  resolveUpdateCheck,
  saveConfig,
} from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";

const FIELDS = [
  ["update_check", "updateCheck"],
  ["auto_update", "autoUpdate"],
  ["auto_reload", "autoReload"],
  ["inbox_commands", "inboxCommands"],
] as const;

export function updateSwitchesState() {
  const config = loadConfig();
  return {
    update_check: { on: resolveUpdateCheck(config), env: parseUpdateCheckEnv() ?? null },
    auto_update: { on: resolveAutoUpdate(config), env: parseAutoUpdateEnv() ?? null },
    auto_reload: { on: resolveAutoReload(config, {}) },
    inbox_commands: { on: resolveInboxCommands(config, {}) },
  };
}

/** Save the switches the body names (booleans) into config.json. `validateOnly`: check and write nothing. */
export function saveUpdateSwitches(body: Record<string, unknown>, validateOnly = false) {
  const toSave: { updateCheck?: boolean; autoUpdate?: boolean; autoReload?: boolean; inboxCommands?: boolean } = {};
  for (const [field, key] of FIELDS) {
    if (body[field] === undefined) continue;
    if (typeof body[field] !== "boolean") throw new InboxError("validation_error", `${field}: must be a boolean.`, { field });
    toSave[key] = body[field] as boolean;
  }
  if (validateOnly || Object.keys(toSave).length === 0) return updateSwitchesState();
  saveConfig(toSave);
  const saved = loadConfig();
  if ((Object.keys(toSave) as (keyof typeof toSave)[]).some((key) => saved[key] !== toSave[key])) {
    throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
  }
  return updateSwitchesState();
}
