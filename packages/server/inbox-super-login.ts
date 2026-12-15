/**
 * Super threads' share of the start-at-login item (docs/agent-guides/inbox-super-threads.md, "After a reboot"): a
 * watch or a poll needs the Inbox running after a reboot only while a super thread is kept on this computer. The
 * switch is on unless turned off, so the switch alone never asks for the item: an update adds none.
 */
type Kept = { triggers?: readonly unknown[] | null; deleted_at?: string | null };

/** `scheduledSwitch`'s `alsoWants`: Super threads on and one kept here (not deleted). */
export const superKeepsLogin =
  (on: () => boolean, records: () => readonly Kept[]) =>
  (): boolean =>
    on() && records().some((r) => (r.triggers?.length ?? 0) > 0 && !r.deleted_at);
