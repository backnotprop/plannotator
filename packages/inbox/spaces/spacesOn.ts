/**
 * Local spaces in the window (docs/agent-guides/inbox-spaces.md), behind the hidden experimental switch `spaces`. The
 * Inbox sends `experimental.spaces` only while it is on, so with it off no row, page or request exists.
 */
declare module '../api' {
  // api.ts is at its size ceiling (tests/inbox-size-ceilings.json): the field is declared here.
  interface InboxExperimentalSettings {
    spaces?: { on: boolean; env: boolean | null };
  }
}

export function spacesOnOf(settings: { experimental?: { spaces?: { on: boolean } } } | null | undefined): boolean {
  return settings?.experimental?.spaces?.on === true;
}
