/**
 * The setup script a cloud environment runs. What regresses if it fails: sessions that can't reach the Inbox, or a
 * pairing where it is seen.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLOUD_INSTALL_COMMAND, inboxCloudSetup } from "./inbox-cloud";

describe("the cloud setup script", () => {
  test.skipIf(process.platform === "win32")("is two pastes; the command it leaves runs the installed binary with the pairing, run twice too, and prints no pairing", () => {
    const setup = inboxCloudSetup("claude-environment", "plannotator-pairing-2.abc_DEF-1", "relay.example", "Cloud");
    if (setup.kind !== "steps") throw new Error("no steps");
    expect(setup.steps.map((step) => step.id)).toEqual(["domains", "script"]);
    expect(setup.steps[0]!.text.split("\n")).toEqual(["plannotator.ai", "relay.example"]);
    const root = mkdtempSync(join(tmpdir(), "plannotator-cloud-setup-"));
    try {
      mkdirSync(join(root, "local/bin"), { recursive: true });
      const binary = `#!/bin/bash\necho "binary $PLANNOTATOR_PAIRING $#:$2"\n`;
      writeFileSync(join(root, "binary"), binary);
      const install = `mkdir -p ~/.local/bin && cp "${root}/binary" ~/.local/bin/plannotator && chmod 755 ~/.local/bin/plannotator`;
      const script = setup.steps[1]!.text.replace(CLOUD_INSTALL_COMMAND, install).replaceAll("/usr/local/", `${root}/local/`);
      const env = { HOME: root, PATH: `${root}/.local/bin:${root}/local/bin:/usr/bin:/bin` };
      for (const _run of [1, 2]) expect(Bun.spawnSync(["/bin/bash"], { env, stdin: new TextEncoder().encode(script) }).exitCode).toBe(0);
      // Found first on PATH, the bare binary would run without the pairing.
      const ran = Bun.spawnSync(["/bin/bash", "-c", `plannotator call 'two words'`], { env });
      expect(ran.stdout.toString()).toBe("binary plannotator-pairing-2.abc_DEF-1 2:two words\n");
      expect(readFileSync(join(root, "local/lib/plannotator/plannotator"), "utf8")).toBe(binary);
      expect(readFileSync(join(root, ".claude/CLAUDE.md"), "utf8")).toContain("plannotator inbox call");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
