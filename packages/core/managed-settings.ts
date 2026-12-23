/**
 * The words a person sees for a setting their organization locked in its managed settings file
 * (`loadManagedSettings` in packages/shared/config.ts), in one place for the owner to approve. Here,
 * not in packages/shared, because the browser's Settings page and the server's refusal both show them.
 */
export const MANAGED_SETTING_WORDS = {
  /** Beside a setting the organization has locked. */
  locked: "Set by your organization.",
  /** A write to a locked setting is refused with this error. */
  refused: "Your organization manages this setting, so it can't be changed here.",
} as const;
