/**
 * Settings → About's switches, saved by `POST /api/inbox/settings` into config.json (the Inbox is Bun-only, so this
 * has no Pi twin):
 *  - `update_check` (`updateCheck`, PLANNOTATOR_UPDATE_CHECK): tell me when a new version is out;
 *  - `auto_update` (`autoUpdate`, PLANNOTATOR_AUTO_UPDATE): keep Plannotator up to date;
 *  - `auto_reload` (`autoReload`, PLANNOTATOR_AUTO_RELOAD): Claude Code and Pi sessions reload an updated Plannotator
 *    by themselves. The same key both read at a session's start (`resolveAutoReloadEnabled` in the Claude Code mod's
 *    enabled.ts, `resolveAutoReload` in Pi), so a switch turned off here reaches every session started after it.
 * Each answers its effective value and, when the env var decides, that value (`env`), as the Inbox's environment has it.
 */
import {
  loadConfig,
  parseAutoReloadEnv,
  parseAutoUpdateEnv,
  parseUpdateCheckEnv,
  resolveAutoReload,
  resolveAutoUpdate,
  resolveUpdateCheck,
  saveConfig,
} from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";

const FIELDS = [
  ["update_check", "updateCheck"],
  ["auto_update", "autoUpdate"],
  ["auto_reload", "autoReload"],
] as const;

export function updateSwitchesState() {
  const config = loadConfig();
  return {
    update_check: { on: resolveUpdateCheck(config), env: parseUpdateCheckEnv() ?? null },
    auto_update: { on: resolveAutoUpdate(config), env: parseAutoUpdateEnv() ?? null },
    auto_reload: { on: resolveAutoReload(config), env: parseAutoReloadEnv() ?? null },
  };
}

/** Save the switches the body names (booleans) into config.json. `validateOnly`: check and write nothing. */
export function saveUpdateSwitches(body: Record<string, unknown>, validateOnly = false) {
  const toSave: { updateCheck?: boolean; autoUpdate?: boolean; autoReload?: boolean } = {};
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
