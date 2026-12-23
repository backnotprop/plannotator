import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const FILES = ["apps/skills/claude/plannotator-inbox/SKILL.md", "apps/opencode-plugin/commands/plannotator-inbox.md", "apps/skills/core/plannotator-inbox/SKILL.md"];
const WORDS = ["off; echo x", "$(echo x)", "`echo x`", "'; echo x; '", "off then tidy notes.md", ""];

describe.skipIf(process.platform === "win32")("/plannotator-inbox never pastes the person's words into a shell line", () => {
  for (const path of FILES) {
    test(path, () => {
      const text = readFileSync(join(root, path), "utf8");
      const lines = [...text.matchAll(/`(plannotator inbox[^`]*)`|```bash\n(plannotator inbox[^\n]*)\n```/g)].map((match) => (match[1] ?? match[2])!);
      expect(lines).toContain("plannotator inbox --open");
      const bin = mkdtempSync(join(tmpdir(), "plannotator-args-shell-"));
      try {
        writeFileSync(join(bin, "plannotator"), '#!/bin/sh\nfor a in "$@"; do printf "[%s]" "$a"; done\n');
        chmodSync(join(bin, "plannotator"), 0o755);
        for (const line of lines) {
          for (const words of WORDS) {
            const pasted = line.replaceAll("$ARGUMENTS", words).replaceAll("{{args}}", words);
            const run = Bun.spawnSync(["/bin/sh", "-c", pasted], { env: { PATH: `${bin}:/usr/bin:/bin` } });
            expect(run.stdout.toString()).toBe(line.split(" ").slice(1).map((arg) => `[${arg}]`).join(""));
          }
        }
      } finally {
        rmSync(bin, { recursive: true, force: true });
      }
    });
  }
});
