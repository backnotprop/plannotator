import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { RUN_COMPANION_COMMAND } from "@plannotator/server/claude-run-companion";
import { UPDATE_HOST_COMMAND } from "@plannotator/server/auto-update";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import {
  findClosestSubcommand,
  findUnknownSubcommand,
  formatUnknownSubcommandError,
  KNOWN_SUBCOMMANDS,
} from "./unknown-subcommand";

describe("unknown subcommand", () => {
  test("the known command registry matches the dispatcher", () => {
    const source = readFileSync(resolve(import.meta.dir, "index.ts"), "utf8");
    const dispatched = new Set(
      [...source.matchAll(/args\[0\] === "([^"]+)"/g)].map((match) => match[1]),
    );

    expect(dispatched.size).toBeGreaterThan(10);
    expect(dispatched).toEqual(KNOWN_SUBCOMMANDS);
    // The detached child a CLI session starts for Claude Code's companion plugin runs this name.
    expect(dispatched.has(RUN_COMPANION_COMMAND)).toBe(true);
    // The detached Windows update starts its own binary with this name.
    expect(dispatched.has(UPDATE_HOST_COMMAND)).toBe(true);
  });

  test("leaves flags and the no-argument hook invocation to the dispatcher", () => {
    expect(findUnknownSubcommand([])).toBeNull();
    expect(findUnknownSubcommand(["--help"])).toBeNull();
    expect(findUnknownSubcommand(["-v"])).toBeNull();
    expect(findUnknownSubcommand(["review", "--nonsense"])).toBeNull();
  });

  test("reports the offending token", () => {
    expect(findUnknownSubcommand(["annotatte", "README.md"])).toBe("annotatte");
    expect(findUnknownSubcommand(["xyzzy"])).toBe("xyzzy");
  });

  test("suggests the nearest documented command", () => {
    expect(findClosestSubcommand("annotatte")).toBe("annotate");
    expect(findClosestSubcommand("revieww")).toBe("review");
    expect(findClosestSubcommand("guid")).toBe("guide");
    expect(findClosestSubcommand("annot")).toBe("annotate");
    expect(findClosestSubcommand("a")).toBeNull();
    expect(findClosestSubcommand("xyzzy")).toBeNull();
    expect(findClosestSubcommand("x".repeat(10_000))).toBeNull();
  });

  test("an unreleased subcommand is never suggested", () => {
    // HIDDEN_SUBCOMMANDS is empty now that the Inbox launched, so the filter
    // is driven with its own set: a hidden name must not be advertised by a
    // typo, while the same typo finds it once it is released.
    const hidden = new Set(["inbox"]);
    expect(findClosestSubcommand("inbo", hidden)).toBeNull();
    expect(findClosestSubcommand("inbx", hidden)).toBeNull();
    expect(findClosestSubcommand("inbo")).toBe("inbox");
    expect(findClosestSubcommand("inbx")).toBe("inbox");
  });

  test("the launched Inbox dispatches and is suggested", () => {
    expect(findUnknownSubcommand(["inbox", "--background"])).toBeNull();
    expect(formatUnknownSubcommandError("inbo")).toContain("plannotator inbox");
  });

  test("error text names the typo and points at --help", () => {
    const message = formatUnknownSubcommandError("annotatte");
    expect(message).toContain("Unknown command: annotatte");
    expect(message).toContain("plannotator annotate");
    expect(message).toContain("--help");
  });

  test("a typo'd subcommand exits instead of blocking on an open stdin", async () => {
    // The spawned CLI imports ../dist/{index,review}.html at module load.
    // Dev machines always have them built, but CI's test job does not build
    // the apps, so drop empty placeholders for any missing artifact and
    // remove exactly what this test created afterwards. The guard under test
    // exits before either page is ever served, so content is irrelevant.
    const created = stubHookDistHtml();
    try {
    const proc = Bun.spawn(
      [
        "bun",
        "run",
        resolve(import.meta.dir, "index.ts"),
        "annotatte",
        "README.md",
      ],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const timeout = setTimeout(() => proc.kill(), 15_000);
    const [stderr, code] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timeout);

    expect(code).toBe(1);
    expect(stderr).toContain("Unknown command: annotatte");
    expect(stderr).toContain("plannotator annotate");
    } finally {
      // Only the stubs this test wrote; never the dist folder (a build may be writing into it).
      removeStubbedHtml(created);
    }
  }, 30_000);
});
