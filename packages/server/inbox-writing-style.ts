/**
 * Settings → Prompts' "How agents write to you" (packages/shared/inbox/writing-style.ts): what the page reads, and the
 * one way it is written, the person's Settings save (`POST /api/inbox/settings` `{ prompts: { writing_style } }`). No
 * agent action, command or linked computer writes it.
 */

import type { InboxPromptsSettings } from "@plannotator/core/inbox-types";
import { loadConfig, saveConfig, type PlannotatorConfig } from "@plannotator/shared/config";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { cleanInboxWritingStyle, inboxWritingStyleOf, INBOX_WRITING_STYLE_DEFAULT, INBOX_WRITING_STYLE_MAX } from "@plannotator/shared/inbox/writing-style";

/** What the page shows: the text in effect, whether the person chose it, the default and the cap. */
export function inboxWritingStyleModel(config: PlannotatorConfig): NonNullable<InboxPromptsSettings["writing_style"]> {
  return {
    text: inboxWritingStyleOf(config),
    own: typeof config.inboxWritingStyle === "string" || config.inboxBro === false,
    default: INBOX_WRITING_STYLE_DEFAULT,
    max: INBOX_WRITING_STYLE_MAX,
  };
}

/**
 * Check `writing_style`: a string (cleaned as agents get it; blank is off) or null (the default). Over the cap once
 * cleaned: refused (422). The default text itself is null, so it follows Plannotator's sentence.
 */
export function parseWritingStyle(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new InboxError("validation_error", "prompts.writing_style: a string ('' turns it off), or null for the default.", { field: "prompts.writing_style" });
  }
  const text = cleanInboxWritingStyle(value);
  if (text.length > INBOX_WRITING_STYLE_MAX) {
    throw new InboxError(
      "validation_error",
      `prompts.writing_style: at most ${INBOX_WRITING_STYLE_MAX} characters (this one has ${text.length.toLocaleString("en-US")}).`,
      { field: "prompts.writing_style" },
    );
  }
  return text === INBOX_WRITING_STYLE_DEFAULT ? null : text;
}

/** Write a checked value, read back. Null also forgets Bro mode's old switch, so the default is on again. */
export function saveWritingStyle(text: string | null): void {
  saveConfig(text === null ? { inboxWritingStyle: undefined, inboxBro: undefined } : { inboxWritingStyle: text });
  const saved = loadConfig();
  const ok = text === null ? saved.inboxWritingStyle === undefined && saved.inboxBro === undefined : saved.inboxWritingStyle === text;
  if (!ok) {
    throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
  }
}
