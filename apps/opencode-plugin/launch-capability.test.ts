import { expect, test } from "bun:test";
import path from "node:path";
import { OPENCODE_LAUNCH_ENV, OPENCODE_LAUNCH_WATCH_ENV } from "@plannotator/shared/inbox/opencode-launch";

test("the plugin's server bundle carries the launch env and the watch list's, which the Inbox reads in an installed copy to offer New OpenCode session and to share one server", async () => {
  const built = await Bun.build({ entrypoints: [path.join(import.meta.dir, "server.ts")], target: "node", external: ["@opencode/plugin"] });
  expect(built.success).toBe(true);
  const text = (await Promise.all(built.outputs.map((output) => output.text()))).join("\n");
  expect(text).toContain(OPENCODE_LAUNCH_ENV);
  expect(text).toContain(OPENCODE_LAUNCH_WATCH_ENV);
}, 60_000);
