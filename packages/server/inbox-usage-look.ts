/**
 * How the Inbox looks, for the anonymous usage report (inbox-usage-facts.ts): read from config.json at report time,
 * as the Inbox's windows read it, and turned into the fixed facts of @plannotator/core/usage-metrics (version 3).
 * Only switches and choices come out: never a theme's or font's name, a colour, or a sidebar item's name.
 *
 * What it does not say, because the server does not know it: the list view (each browser's cookie: the window counts
 * the view it has chosen, `inbox.view.*`), whether the sidebar is collapsed (each browser's), and whether the rows were ever
 * changed (a window also saves the look when it adopts its browser's old cookies, so a save is not a person's change):
 * `inbox.rows.custom` says the rows differ from the default now.
 */
import { INBOX_ROWS_DEFAULT, INBOX_ROWS_OPTIONS, inboxRowsRead, inboxRowsSaved, isInboxTextSize, INBOX_TEXT_SIZE_DEFAULT, type InboxRowsOption } from "@plannotator/core/inbox-types";
import { inboxSidebarReadStored } from "@plannotator/core/inbox-sidebar";
import { USAGE_ROW_OPTIONS, type UsageRowOption } from "@plannotator/core/usage-metrics";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { sidebarCustomizedByPerson } from "./inbox-connect-pill-off";

/** A row option's fact name: its stored name in snake case (`smallNames` → `small_names`). */
export const usageRowOption = (name: InboxRowsOption): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** The look's facts: `inbox.rows.*`, `inbox.look.*`. */
export function usageInboxLook(config: PlannotatorConfig): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  // The look the windows show: a look saved under the old defaults reads as today's; never saved reads as the default.
  const rows = inboxRowsSaved(inboxRowsRead(config.inboxRows), config.inboxRowsDefaults) ?? [...INBOX_ROWS_DEFAULT];
  for (const name of INBOX_ROWS_OPTIONS) {
    const fact = usageRowOption(name);
    // An option added after this report version is not in its list (its test says so): it is left out, never sent.
    if ((USAGE_ROW_OPTIONS as readonly string[]).includes(fact)) out[`inbox.rows.${fact as UsageRowOption}`] = rows.includes(name) ? 1 : 0;
  }
  out["inbox.rows.custom"] = rows.length === INBOX_ROWS_DEFAULT.length && INBOX_ROWS_DEFAULT.every((name) => rows.includes(name)) ? 0 : 1;

  const size = isInboxTextSize(config.inboxTextSize) ? config.inboxTextSize : INBOX_TEXT_SIZE_DEFAULT;
  out["inbox.look.text_size"] = size < INBOX_TEXT_SIZE_DEFAULT ? "smaller" : size > INBOX_TEXT_SIZE_DEFAULT ? "larger" : "default";

  const mode = config.theme && typeof config.theme === "object" ? config.theme.mode : undefined;
  out["inbox.look.theme"] = mode === "light" || mode === "dark" || mode === "system" ? mode : "unset";

  out["inbox.look.sidebar_custom"] = sidebarCustom(config) ? 1 : 0;
  return out;
}

/** The sidebar as the windows read it: a layout they cannot read (`null`, text, a list) is the shipped one. Never throws. */
function sidebarCustom(config: PlannotatorConfig): boolean {
  try {
    const rev = config.inboxSidebarRev;
    const off = config.inboxSidebarConnectOff;
    return sidebarCustomizedByPerson(
      {
        inboxSidebar: inboxSidebarReadStored(config.inboxSidebar) ? config.inboxSidebar : undefined,
        inboxSidebarConnectOff: off && typeof off === "object" ? off : undefined,
      },
      typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0 ? rev : 0,
    );
  } catch {
    return false;
  }
}
