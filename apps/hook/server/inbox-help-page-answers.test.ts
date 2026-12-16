/**
 * `plannotator inbox --help` and pages that answer questions, which ship hidden behind the experimental `views`
 * switch. What regresses: every agent reading how to make a page answer while the switch is off, or an agent with it
 * on not finding the attribute's form.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "@plannotator/server/inbox-agents";
import { formatInboxHelp } from "./inbox-help";

const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-help-page-answers-")));
const home = join(root, "home");
mkdirSync(home, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const base = {
  command: ["/opt/example/plannotator"],
  dataDir: "/home/someone/.plannotator",
  platform: "linux" as const,
  agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { HOME: home, PATH: "" } }),
};

test("off (the default), the guide never names a page's answers; on, it shows the attribute once", () => {
  const unset = formatInboxHelp(base);
  expect(formatInboxHelp({ ...base, views: false })).toBe(unset);
  expect(unset).not.toContain("data-pn-");
  const on = formatInboxHelp({ ...base, views: true });
  expect(on.split("data-pn-answers='{").length).toBe(2);
  // On, the general picture rules name the page's exception where they stand; off, they keep their words.
  const rules = (help: string) => help.split("\n").filter((l) => l.startsWith("- Pictures: ") || l.startsWith("- `attachments`: ") || l.includes("fenced as `html`"));
  expect(rules(on).length).toBe(3);
  for (const line of rules(on)) expect(line).toContain("file name");
  for (const line of rules(unset)) expect(line).not.toContain("file name");
});
