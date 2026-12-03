import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseDotenv, projectEnvAssignments, projectEnvFiles } from "./project-env";

/** A start folder held in memory: file name to text. */
const folder = (files: Record<string, string>) => (name: string) => files[name] ?? null;

describe("project .env settings", () => {
  test("an allowed setting from .env applies when the real environment does not set it", () => {
    expect(projectEnvAssignments({ env: {}, readFile: folder({ ".env": "PLANNOTATOR_PORT=19555\n" }) })).toEqual({ PLANNOTATOR_PORT: "19555" });
  });

  test("the real environment wins, even when it sets an empty value", () => {
    const readFile = folder({ ".env": "PLANNOTATOR_PORT=19555\nNO_ANON_PING=1\n" });
    expect(projectEnvAssignments({ env: { PLANNOTATOR_PORT: "19600", NO_ANON_PING: "" }, readFile })).toEqual({});
  });

  test("settings that choose a program, move data, weaken a guard or write elsewhere are ignored", () => {
    const readFile = folder({
      ".env": [
        "PLANNOTATOR_BROWSER=/usr/bin/true", // runs a program
        "BROWSER=/usr/bin/true",
        "PLANNOTATOR_SHARE_URL=http://127.0.0.1:9/marker", // sends data elsewhere
        "PLANNOTATOR_DATA_DIR=./marker-data", // moves where data is kept
        "PLANNOTATOR_TEST_SANDBOX=1", // a test switch
        "PLANNOTATOR_REMOTE=1", // exposure
        "PLANNOTATOR_AUTO_UPDATE=1", // turns something on
        "PLANNOTATOR_READY_FILE=./marker-ready", // writes outside the project's own files
        "GIT_CONFIG_COUNT=1",
        "NODE_OPTIONS=--marker",
        "HTTPS_PROXY=http://127.0.0.1:9",
        "PATH=/marker",
        "HOME=/marker",
        "OPENAI_API_KEY=marker",
        "",
      ].join("\n"),
    });
    expect(projectEnvAssignments({ env: {}, readFile })).toEqual({});
  });

  test("off switches take only their off values", () => {
    const off = folder({ ".env": "PLANNOTATOR_SHARE=disabled\nPLANNOTATOR_INBOX=off\nPLANNOTATOR_JINA=false\n" });
    expect(projectEnvAssignments({ env: {}, readFile: off })).toEqual({ PLANNOTATOR_SHARE: "disabled", PLANNOTATOR_INBOX: "off", PLANNOTATOR_JINA: "false" });
    const on = folder({ ".env": "PLANNOTATOR_SHARE=enabled\nPLANNOTATOR_JINA=1\nPLANNOTATOR_PORT=http://x\nPLANNOTATOR_PORT=99999\n" });
    expect(projectEnvAssignments({ env: {}, readFile: on })).toEqual({});
  });

  test("no file, an unreadable file or a malformed file changes nothing and does not throw", () => {
    expect(projectEnvAssignments({ env: {}, readFile: () => null })).toEqual({});
    expect(projectEnvAssignments({ env: {}, readFile: () => { throw new Error("EACCES"); } })).toEqual({});
    const junk = folder({ ".env": "\u0000ÿ=x\n===\nPLANNOTATOR_PORT\n'unterminated\nPLANNOTATOR_PORT=\"19555\n" });
    expect(projectEnvAssignments({ env: {}, readFile: junk })).toEqual({});
  });

  test("files are read in Bun's order: .env.<mode>.local, .env.local, .env.<mode>, .env", () => {
    const files = {
      ".env": "PLANNOTATOR_PORT=19001\nPLANNOTATOR_LIVE_PORT=19101\nPLANNOTATOR_GLIMPSE_WIDTH=1001\nPLANNOTATOR_GLIMPSE_HEIGHT=1001\n",
      ".env.development": "PLANNOTATOR_PORT=19002\nPLANNOTATOR_LIVE_PORT=19102\nPLANNOTATOR_GLIMPSE_WIDTH=1002\n",
      ".env.local": "PLANNOTATOR_PORT=19003\nPLANNOTATOR_LIVE_PORT=19103\n",
      ".env.development.local": "PLANNOTATOR_PORT=19004\n",
      ".env.production": "PLANNOTATOR_PORT=19005\n",
      ".env.test": "PLANNOTATOR_LIVE_PORT=19106\n",
    };
    expect(projectEnvAssignments({ env: {}, readFile: folder(files) })).toEqual({
      PLANNOTATOR_PORT: "19004",
      PLANNOTATOR_LIVE_PORT: "19103",
      PLANNOTATOR_GLIMPSE_WIDTH: "1002",
      PLANNOTATOR_GLIMPSE_HEIGHT: "1001",
    });
    expect(projectEnvAssignments({ env: { NODE_ENV: "production" }, readFile: folder(files) }).PLANNOTATOR_PORT).toBe("19003");
    // Under NODE_ENV=test Bun skips .env.local.
    expect(projectEnvAssignments({ env: { NODE_ENV: "test" }, readFile: folder(files) })).toMatchObject({ PLANNOTATOR_PORT: "19001", PLANNOTATOR_LIVE_PORT: "19106" });
    expect(projectEnvFiles("../x")).toEqual([".env.local", ".env"]);
  });

  test("values parse as Bun reads them: quotes, export, comments, spaces", () => {
    const parsed = parseDotenv([
      "# a comment",
      "export A=yes",
      "  B  =  spaced value  ",
      "C=value # trailing note",
      'D="a b\\nc"',
      "E='x # y'",
      "F=`tick`",
      'G="line1',
      'line2"',
      "H=",
    ].join("\r\n"));
    expect(Object.fromEntries(parsed)).toEqual({ A: "yes", B: "spaced value", C: "value", D: "a b\nc", E: "x # y", F: "tick", G: "line1\nline2", H: "" });
  });
});

describe("the CLI's startup loader", () => {
  const root = mkdtempSync(join(tmpdir(), "project-env-load-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("applies allowed settings from the start folder's .env in a real process, and nothing else", () => {
    const loader = resolve(import.meta.dir, "../../apps/hook/server/project-env-load.ts");
    const script = join(root, "print.ts");
    writeFileSync(script, `import ${JSON.stringify(loader)};\nconsole.log(JSON.stringify({ port: process.env.PLANNOTATOR_PORT ?? null, browser: process.env.PLANNOTATOR_BROWSER ?? null, share: process.env.PLANNOTATOR_SHARE ?? null }));\n`);
    writeFileSync(join(root, ".env"), "PLANNOTATOR_PORT=19555\nPLANNOTATOR_BROWSER=/usr/bin/true\nPLANNOTATOR_SHARE=disabled\n");
    // --no-env-file: Bun's own loading is off, as in the compiled binary.
    const run = Bun.spawnSync([process.execPath, "--no-env-file", script], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", HOME: root, PLANNOTATOR_SHARE: "real" },
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    expect(JSON.parse(run.stdout.toString().trim())).toEqual({ port: "19555", browser: null, share: "real" });
  });
});
