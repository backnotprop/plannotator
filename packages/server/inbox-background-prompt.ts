/**
 * Settings -> Prompts' "Background sessions" (issue #6131): what the page reads, and the one way it is written, the
 * person's Settings save (`POST /api/inbox/settings` `{ prompts: { background_prompt } }`). No agent action, command or
 * linked computer writes it.
 */

import type { InboxPromptsSettings } from "@plannotator/core/inbox-types";
import { loadConfig, saveConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import {
  INBOX_BACKGROUND_PROMPT_DEFAULT,
  INBOX_BACKGROUND_PROMPT_MAX,
  inboxBackgroundPromptOf,
} from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** What the page shows: the text in effect, whether the person chose it, the default and the cap. */
export function inboxBackgroundPromptModel(config: PlannotatorConfig): NonNullable<InboxPromptsSettings["background_prompt"]> {
  return {
    text: inboxBackgroundPromptOf(config),
    own: typeof config.inboxBackgroundPrompt === "string",
    default: INBOX_BACKGROUND_PROMPT_DEFAULT,
    max: INBOX_BACKGROUND_PROMPT_MAX,
  };
}

/**
 * Check `background_prompt`: a string (blank is off) or null (the default). Over the cap: refused (422). The default
 * text itself is null, so it follows Plannotator's sentence.
 */
export function parseBackgroundPrompt(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new InboxError(
      "validation_error",
      "prompts.background_prompt: a string ('' turns it off), or null for the default.",
      { field: "prompts.background_prompt" },
    );
  }
  const trimmed = value.trim();
  if (trimmed === "") return "";
  if (trimmed.length > INBOX_BACKGROUND_PROMPT_MAX) {
    throw new InboxError(
      "validation_error",
      `prompts.background_prompt: at most ${INBOX_BACKGROUND_PROMPT_MAX.toLocaleString("en-US")} characters (this one has ${trimmed.length.toLocaleString("en-US")}).`,
      { field: "prompts.background_prompt" },
    );
  }
  return trimmed === INBOX_BACKGROUND_PROMPT_DEFAULT ? null : trimmed;
}

/** Write a checked value, read back. */
export function saveBackgroundPrompt(text: string | null): void {
  saveConfig(text === null ? { inboxBackgroundPrompt: undefined } : { inboxBackgroundPrompt: text });
  const saved = loadConfig();
  const ok = text === null ? saved.inboxBackgroundPrompt === undefined : saved.inboxBackgroundPrompt === text;
  if (!ok) {
    throw new InboxError(
      "config_not_saved",
      "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.",
    );
  }
}
