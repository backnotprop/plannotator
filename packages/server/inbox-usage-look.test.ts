/**
 * How the Inbox looks, in the anonymous usage report (inbox-usage-look.ts, report version 3). Guards: each row option,
 * the text size, the theme mode and the sidebar are read as the Inbox's windows read them (a look saved under the old
 * defaults, rivals settled, unknown names dropped); the facts reach a report the Worker accepts; a theme's or font's
 * name, a colour or a sidebar item never reaches it; and a row option added to core without a usage fact fails here,
 * so a version's fact list never changes under the Worker.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_ROWS_OPTIONS } from "@plannotator/core/inbox-types";
import { parseUsageReport, USAGE_ROW_OPTIONS } from "@plannotator/core/usage-metrics";
import type { PlannotatorConfig } from "@plannotator/shared/config";
import { buildUsageReport } from "@plannotator/shared/usage-report";
import { inboxUsageFacts, type UsageFactsStore } from "./inbox-usage-facts";
import { usageInboxLook, usageRowOption } from "./inbox-usage-look";

const DAY = "2026-11-30";

/** The row options that are on, by fact name. */
const rowsOn = (config: PlannotatorConfig) => {
  const look = usageInboxLook(config);
  return USAGE_ROW_OPTIONS.filter((o) => look[`inbox.rows.${o}`] === 1);
};

const emptyStore: UsageFactsStore = {
  decisionDataInput: () => ({ messages: [], byId: new Map(), questions: [], headOf: (id: string) => id, labelOf: () => null, closedByArchive: () => false, reaskListedIds: () => [] }) as any,
  launchedRoots: () => [],
  initiatives: () => [],
  threadTagMarkList: () => [],
  scheduledThreads: () => [],
  artifactPins: () => [],
  threadIds: () => [],
  replyDraft: () => null,
  listProjects: () => [],
};

/** The report the Worker would read for this config, as (fact, value) pairs. */
const reported = (config: PlannotatorConfig) => {
  const facts = inboxUsageFacts(DAY, { store: emptyStore, config: () => config, links: () => [], devices: () => [], env: {}, platform: "darwin" });
  const body = JSON.stringify(buildUsageReport(DAY, ["inbox"], new Map(), facts));
  return { body, facts: new Map(parseUsageReport(body, "2026-12-01")!.facts) };
};

describe("usageInboxLook", () => {
  test("every row option the Inbox has is a usage fact, and every usage fact is a row option", () => {
    // A row option added to core without a fact here fails: add it in a new report version (README, "Report versions").
    expect(INBOX_ROWS_OPTIONS.map(usageRowOption)).toEqual([...USAGE_ROW_OPTIONS]);
  });

  test("never saved: the default look (smaller thread names only), not changed, text size default, theme never chosen, sidebar as shipped", () => {
    expect(rowsOn({})).toEqual(["small_names"]);
    expect(usageInboxLook({})).toMatchObject({ "inbox.rows.custom": 0, "inbox.look.text_size": "default", "inbox.look.theme": "unset", "inbox.look.sidebar_custom": 0 });
  });

  test("a saved look reads as the windows read it: rivals settled, unknown names dropped, old defaults as today's", () => {
    // No preview wins over two lines; Compact wins over Roomy.
    const saved = { inboxRows: ["compact", "roomy", "previewTwo", "hidePreview", "relativeTime"], inboxRowsDefaults: 2 };
    expect(rowsOn(saved)).toEqual(["compact", "hide_preview", "relative_time"]);
    expect(usageInboxLook(saved)["inbox.rows.custom"]).toBe(1);
    // A name this build does not know is dropped: the look is the default.
    expect(usageInboxLook({ inboxRows: ["smallNames", "sparkles"], inboxRowsDefaults: 2 })["inbox.rows.custom"]).toBe(0);
    // Every option off, saved before smaller names were the default, was never a choice: it reads as the default.
    expect(rowsOn({ inboxRows: [] })).toEqual(["small_names"]);
    expect(usageInboxLook({ inboxRows: [] })["inbox.rows.custom"]).toBe(0);
    // Every option off chosen today is a change.
    expect(rowsOn({ inboxRows: [], inboxRowsDefaults: 2 })).toEqual([]);
    expect(usageInboxLook({ inboxRows: [], inboxRowsDefaults: 2 })["inbox.rows.custom"]).toBe(1);
  });

  test("text size: 12 and 13 are smaller, 14 or unset default, 15 larger; anything else default", () => {
    const size = (inboxTextSize: unknown) => usageInboxLook({ inboxTextSize } as PlannotatorConfig)["inbox.look.text_size"];
    expect([12, 13, 14, 15, undefined, 16, "15", 14.5].map(size)).toEqual(["smaller", "smaller", "default", "larger", "default", "default", "default", "default"]);
  });

  test("theme mode: light, dark or system as chosen; never chosen (or nonsense) is unset", () => {
    const mode = (theme: unknown) => usageInboxLook({ theme } as PlannotatorConfig)["inbox.look.theme"];
    expect([{ mode: "light" }, { mode: "dark" }, { mode: "system" }, { light: "catppuccin" }, { mode: "neon" }, undefined, "dark"].map(mode)).toEqual(["light", "dark", "system", "unset", "unset", "unset", "unset"]);
  });

  test("sidebar: customized once the person saved a layout; the Connect pill's own switch-off alone is not the person's", () => {
    const custom = (config: PlannotatorConfig) => usageInboxLook(config)["inbox.look.sidebar_custom"];
    expect(custom({})).toBe(0);
    expect(custom({ inboxSidebar: { top: ["inbox"], bottom: [], hidden: ["copy-prompt"], v: 2 }, inboxSidebarRev: 3 })).toBe(1);
    expect(custom({ inboxSidebar: { hidden: ["copy-prompt"], v: 2 }, inboxSidebarRev: 1, inboxSidebarConnectOff: { first: true, rev: 1 } })).toBe(0);
    expect(custom({ inboxSidebar: { hidden: ["copy-prompt", "drafts"], v: 2 }, inboxSidebarRev: 2, inboxSidebarConnectOff: { first: true, rev: 1 } })).toBe(1);
  });

  test("a malformed look in config.json reads as the default and never throws", () => {
    const defaults = { "inbox.rows.custom": 0, "inbox.look.text_size": "default", "inbox.look.theme": "unset", "inbox.look.sidebar_custom": 0 };
    const broken: unknown[] = [
      { inboxRows: null },
      { inboxRows: "compact" },
      { inboxRows: 7 },
      { inboxRows: { compact: true } },
      { inboxRows: [null, 3, { name: "compact" }] },
      { inboxRows: ["smallNames"], inboxRowsDefaults: "2" },
      { inboxSidebar: null },
      { inboxSidebar: "custom" },
      { inboxSidebar: 4 },
      { inboxSidebar: [] },
      { inboxSidebarRev: "3" },
      { inboxSidebarRev: -1 },
      { inboxSidebarRev: 1.5 },
      { inboxSidebarConnectOff: "yes" },
      { inboxSidebarConnectOff: null, inboxSidebarRev: null },
      { theme: null, inboxTextSize: null },
    ];
    for (const config of broken) {
      expect(rowsOn(config as PlannotatorConfig)).toEqual(["small_names"]);
      expect(usageInboxLook(config as PlannotatorConfig)).toMatchObject(defaults);
    }
  });

  test("the look reaches a report the Worker accepts, and no name, colour or item the config holds reaches it", () => {
    const config = {
      inboxRows: ["compact", "boldNames", "marksProjects", "githubPictures"],
      inboxRowsDefaults: 2,
      inboxTextSize: 15,
      inboxFont: "Charter Harbor",
      theme: { mode: "dark", light: "fern-api-light", dark: "quill-docs-dark" },
      inboxSidebar: { top: ["ledger-board"], bottom: [], hidden: ["copy-prompt"], v: 2 },
      inboxSidebarRev: 4,
    } as PlannotatorConfig;
    const { body, facts } = reported(config);
    expect(["compact", "bold_names", "marks_projects", "github_pictures", "custom"].map((o) => facts.get(`inbox.rows.${o}`))).toEqual(["1", "1", "1", "1", "1"]);
    expect([facts.get("inbox.rows.small_names"), facts.get("inbox.look.text_size"), facts.get("inbox.look.theme"), facts.get("inbox.look.sidebar_custom")]).toEqual(["0", "larger", "dark", "1"]);
    for (const secret of ["Charter", "Harbor", "fern-api", "quill-docs", "ledger", "copy-prompt", "boldNames", "15"]) expect(body).not.toContain(secret);
  });
});
