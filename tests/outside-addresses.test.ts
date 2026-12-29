/**
 * A company runs Plannotator on its own computers with no outside connections (managed settings
 * `server` / `offline`, environment.md "Managed settings"). This fails when a file gains an address
 * of ours that is not listed here: give the address a switch (a managed key or an existing
 * environment variable the managed settings set), or mark it as text only, then list it.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const SCANNED = ["packages/shared", "packages/server", "packages/core", "packages/references", "apps/hook", "apps/pi-extension", "apps/opencode-plugin"];
const OURS =
  /https?:\/\/[A-Za-z0-9.-]*(?:plannotator\.ai|plannotator\.workers\.dev|guides\.show)|https:\/\/(?:api\.github\.com\/repos|github\.com|raw\.githubusercontent\.com)\/(?:backnotprop|\$\{REPO\})/g;
const SKIP = /node_modules|\/dist\/|\.test\.|\.scenarios\.|\/test\/|\/fixtures\/|\/generated\/|dev-mock|\/e2e\/|\.d\.ts$/;

/** file → what controls it. "text" is a link or words a person reads, never fetched. */
const SWITCHED: Record<string, string> = {
  "apps/hook/hooks/mod/plan.ts": "text",
  "apps/hook/server/inbox-help.ts": "text",
  "apps/opencode-plugin/cli-bridge.ts": "text",
  "packages/core/guide-format.ts": "guideShareUrl (off under server or offline unless given)",
  "packages/core/inbox-cloud.ts": "text: cloud agent setup pages, started by a person",
  "packages/core/inbox-personal-agents.ts": "image base of the hosted personal agents card, shown only to a person asking for it",
  "packages/core/product-feedback.ts": "PLANNOTATOR_FEEDBACK_URL (server or offline → off)",
  "packages/server/guide/guide-cli.ts": "guideShareUrl",
  "packages/server/guide/guide-share.ts": "guideShareUrl",
  "packages/shared/guide-store.ts": "guideShareUrl",
  "packages/shared/config.ts": "guideShareUrl",
  "packages/server/inbox-icon-set-fetch.ts": "PLANNOTATOR_ICON_SETS_URL (managed: off)",
  "packages/server/inbox-icon-set-known.ts": "PLANNOTATOR_ICON_SETS_URL (managed: off)",
  "packages/server/inbox-relay.ts": "PLANNOTATOR_RELAY_URL (server or offline → off)",
  "packages/server/inbox-super.ts": "text",
  "packages/server/inbox.ts": "page security policy only, no request",
  "packages/server/inbox-voice.ts": "text: user-agent",
  "packages/server/index.ts": "shareUrl",
  "packages/server/review.ts": "shareUrl",
  "packages/server/share-url.ts": "shareUrl, pasteUrl (off under server or offline unless both given)",
  "packages/server/plannotator-account.ts": "PLANNOTATOR_ACCOUNT_URL (server → server, offline → off); sign-in is not live",
  "packages/server/update-prepare.ts": "PLANNOTATOR_RELEASE_DOWNLOAD_URL, PLANNOTATOR_INSTALL_SCRIPT_URL (server → <server>/…; offline → no update)",
  "packages/shared/daily-ping.ts": "telemetry: false (server and offline imply it)",
  "packages/shared/usage-report.ts": "telemetry: false (server and offline imply it)",
  "packages/shared/inbox/agent-link.ts": "text",
  "packages/shared/inbox/canvas/scene.ts": "text: a label in a drawing",
  "packages/shared/inbox/decision-post.ts": "text: links in a post a person sends",
  "packages/shared/launch-switch.ts": "PLANNOTATOR_LAUNCH_URL (managed: off)",
  "packages/shared/update-check.ts": "PLANNOTATOR_UPDATE_CHECK, PLANNOTATOR_UPDATE_API_URL (server → <server>/releases/latest; offline → off)",
  "packages/shared/url-to-markdown.ts": "text: user-agent",
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (SKIP.test(path)) return [];
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

test("every address of ours in the code that connects has a switch for a company's managed settings", () => {
  const unlisted: string[] = [];
  for (const dir of SCANNED) {
    for (const file of files(join(root, dir))) {
      const rel = relative(root, file);
      if (!readFileSync(file, "utf8").match(OURS)) continue;
      if (!(rel in SWITCHED)) unlisted.push(rel);
    }
  }
  expect(unlisted, "add a switch to the managed settings (packages/shared/config.ts) and list the file in tests/outside-addresses.test.ts").toEqual([]);
});

test("a listed file still has an address of ours", () => {
  const stale = Object.keys(SWITCHED).filter((rel) => !readFileSync(join(root, rel), "utf8").match(OURS));
  expect(stale).toEqual([]);
});
