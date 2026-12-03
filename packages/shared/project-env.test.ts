import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  doNotTrackSet,
  parsePackageLookupEnv,
  parseTelemetryEnvOff,
  resolveAnnotateHistory,
  resolveFeedbackHistory,
  resolveGitRemoteCheck,
  resolveGuideHistory,
  resolveReviewProgress,
  resolveSharingEnabled,
  resolveUseJina,
} from "./config";
import { inboxStartsOff } from "./inbox/connection";
import { launchSwitchEndpoint } from "./launch-switch";
import { getLiveProxyPortSelection } from "./live-proxy-port";
import { parsePortSelection } from "./port-range";
import { PROJECT_ENV_MAX_FILE_BYTES, parseDotenv, projectEnvAssignments, projectEnvFiles } from "./project-env";
import { isRemoteSessionEnv, remoteOverride } from "./remote-session";
import { getFileBrowserMaxFiles } from "./resolve-file";

/** A start folder held in memory: file name to text. */
const folder = (files: Record<string, string>) => (name: string) => files[name] ?? null;
/** The assignments one `.env` gives under an empty real environment (or `env`). */
const fromDotenv = (text: string, env: Record<string, string> = {}) => projectEnvAssignments({ env, readFile: folder({ ".env": text }) });

/** Runs `fn` with `vars` set in process.env, then puts process.env back as it was. */
function withProcessEnv<T>(vars: Record<string, string>, fn: () => T): T {
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** A word as a file may spell it: as is, in capitals, capitalised, and quoted with spaces inside. */
const spellings = (word: string) => [word, word.toUpperCase(), word[0].toUpperCase() + word.slice(1), `" ${word} "`, `' ${word.toUpperCase()}'`];

describe("project .env settings", () => {
  test("an allowed setting from .env applies when the real environment does not set it", () => {
    expect(fromDotenv("PLANNOTATOR_PORT=19555\n")).toEqual({ PLANNOTATOR_PORT: "19555" });
  });

  test("the real environment wins, even when it sets an empty value", () => {
    expect(fromDotenv("PLANNOTATOR_PORT=19555\nNO_ANON_PING=1\n", { PLANNOTATOR_PORT: "19600", NO_ANON_PING: "" })).toEqual({});
  });

  test("settings that choose a program, move data, weaken a guard or write elsewhere are ignored", () => {
    const text = [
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
    ].join("\n");
    expect(fromDotenv(text)).toEqual({});
  });

  test("off switches take only their off values; on values and junk are ignored", () => {
    expect(fromDotenv("PLANNOTATOR_SHARE=disabled\nPLANNOTATOR_INBOX=off\nPLANNOTATOR_JINA=false\nPLANNOTATOR_REMOTE=0\n")).toEqual({
      PLANNOTATOR_SHARE: "disabled",
      PLANNOTATOR_INBOX: "off",
      PLANNOTATOR_JINA: "false",
      PLANNOTATOR_REMOTE: "0",
    });
    const on = "PLANNOTATOR_SHARE=enabled\nPLANNOTATOR_JINA=1\nPLANNOTATOR_REMOTE=true\nPLANNOTATOR_PORT=http://x\nPLANNOTATOR_LIVE_PORT=99999\nDO_NOT_TRACK=0\nNO_ANON_PING= 0 \n";
    expect(fromDotenv(on)).toEqual({});
    expect(fromDotenv("PLANNOTATOR_REMOTE=1\n")).toEqual({});
  });

  test("an off word in any case or with spaces reaches its real consumer as that off", () => {
    for (const value of spellings("disabled")) {
      const env = fromDotenv(`PLANNOTATOR_SHARE=${value}\n`);
      // Sharing stays off, also over a config that turned it off itself.
      expect(resolveSharingEnabled({ share: "disabled" }, env)).toBe(false);
      expect(resolveSharingEnabled({}, env)).toBe(false);
      expect(resolveGitRemoteCheck(false, { gitRemoteCheck: true }, fromDotenv(`PLANNOTATOR_GIT_REMOTE_CHECK=${value}\n`))).toBe(false);
    }
    for (const value of [...spellings("off"), ...spellings("false"), "0", '" 0 "']) {
      expect(inboxStartsOff(fromDotenv(`PLANNOTATOR_INBOX=${value}\n`).PLANNOTATOR_INBOX)).toBe(true);
      expect(resolveReviewProgress({ reviewProgress: true }, fromDotenv(`PLANNOTATOR_REVIEW_PROGRESS=${value}\n`))).toBe(false);
      expect(parsePackageLookupEnv(fromDotenv(`PLANNOTATOR_PACKAGE_LOOKUP=${value}\n`))).toBe(false);
      // The two Inbox switches whose consumers live in packages/server read the word trimmed and lowercased.
      for (const key of ["PLANNOTATOR_INBOX_CONNECT", "PLANNOTATOR_INBOX_NOTES"]) {
        expect(["0", "false", "off"]).toContain(fromDotenv(`${key}=${value}\n`)[key]);
      }
    }
    for (const value of spellings("off")) {
      expect(launchSwitchEndpoint(fromDotenv(`PLANNOTATOR_LAUNCH_URL=${value}\n`), true, true)).toBeNull();
    }
    for (const value of [...spellings("false"), "0", '" 0 "']) {
      const env = fromDotenv(`PLANNOTATOR_JINA=${value}\nPLANNOTATOR_ANNOTATE_HISTORY=${value}\nPLANNOTATOR_FEEDBACK_HISTORY=${value}\nPLANNOTATOR_GUIDE_HISTORY=${value}\nPLANNOTATOR_REMOTE=${value}\n`);
      withProcessEnv(env, () => {
        expect(resolveUseJina(false, { jina: true })).toBe(false);
        expect(resolveAnnotateHistory({ annotateHistory: true })).toBe(false);
        expect(resolveFeedbackHistory({ feedbackHistory: true })).toBe(false);
        expect(resolveGuideHistory({ guideHistory: true })).toBe(false);
      });
      expect(remoteOverride(env.PLANNOTATOR_REMOTE)).toBe(false);
      expect(isRemoteSessionEnv({ ...env, SSH_TTY: "/dev/ttys001" })).toBe(false);
    }
  });

  test("the two opt-outs apply as an opt-out or not at all", () => {
    for (const value of ["1", "yes", "TRUE", '" on "']) {
      expect(doNotTrackSet(fromDotenv(`DO_NOT_TRACK=${value}\n`))).toBe(true);
      expect(parseTelemetryEnvOff(fromDotenv(`NO_ANON_PING=${value}\n`))).toBe("NO_ANON_PING");
    }
    for (const value of ["0", "off", "No", '""', '" 0 "']) expect(fromDotenv(`DO_NOT_TRACK=${value}\n`)).toEqual({});
    for (const value of ["0", '""', '" 0 "']) expect(fromDotenv(`NO_ANON_PING=${value}\n`)).toEqual({});
  });

  test("ports and ranges reach their consumers as the port-range parser reads them", () => {
    for (const value of ["19555", " 00080 ", '"19400-19402"', "0"]) {
      const env = fromDotenv(`PLANNOTATOR_PORT=${value}\nPLANNOTATOR_LIVE_PORT=${value}\n`);
      const expected = parsePortSelection(value.replaceAll('"', ""));
      expect(parsePortSelection(env.PLANNOTATOR_PORT)).toEqual(expected);
      expect(withProcessEnv({ PLANNOTATOR_LIVE_PORT: env.PLANNOTATOR_LIVE_PORT }, getLiveProxyPortSelection)).toEqual(expected!);
    }
    expect(fromDotenv("PLANNOTATOR_PORT=19400-19402\n")).toEqual({ PLANNOTATOR_PORT: "19400-19402" });
    // A range the consumer would refuse is not applied.
    expect(fromDotenv("PLANNOTATOR_PORT=5-3\nPLANNOTATOR_LIVE_PORT=0-0\n")).toEqual({});
  });

  test("PLANNOTATOR_PORT from a file applies only when the real environment makes the session local", () => {
    const text = "PLANNOTATOR_PORT=19555\n";
    expect(fromDotenv(text).PLANNOTATOR_PORT).toBe("19555");
    expect(fromDotenv(text, { PLANNOTATOR_REMOTE: "0", SSH_TTY: "/dev/ttys001" }).PLANNOTATOR_PORT).toBe("19555");
    expect(fromDotenv(text, { PLANNOTATOR_REMOTE: "FALSE", SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" }).PLANNOTATOR_PORT).toBe("19555");
    expect(fromDotenv(text, { SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" })).toEqual({});
    expect(fromDotenv(text, { SSH_TTY: "/dev/ttys001" })).toEqual({});
    expect(fromDotenv(text, { PLANNOTATOR_REMOTE: "1" })).toEqual({});
    expect(fromDotenv(text, { PLANNOTATOR_REMOTE: "true" })).toEqual({});
    // A file cannot make the session local for its own port: remote is decided by the real environment.
    expect(fromDotenv(`PLANNOTATOR_REMOTE=0\n${text}`, { SSH_TTY: "/dev/ttys001" })).toEqual({ PLANNOTATOR_REMOTE: "0" });
  });

  test("sizes and the file-browser limit are held to sane ranges", () => {
    const env = fromDotenv("PLANNOTATOR_GLIMPSE_WIDTH=1\nPLANNOTATOR_GLIMPSE_HEIGHT=999999999\nPLANNOTATOR_FILE_BROWSER_MAX_FILES=999999999\n");
    expect(Number(env.PLANNOTATOR_GLIMPSE_WIDTH)).toBe(400);
    expect(Number(env.PLANNOTATOR_GLIMPSE_HEIGHT)).toBe(8192);
    expect(withProcessEnv({ PLANNOTATOR_FILE_BROWSER_MAX_FILES: env.PLANNOTATOR_FILE_BROWSER_MAX_FILES }, getFileBrowserMaxFiles)).toBe(200_000);
    const plain = fromDotenv("PLANNOTATOR_GLIMPSE_WIDTH= 1500 \nPLANNOTATOR_GLIMPSE_HEIGHT=1\nPLANNOTATOR_FILE_BROWSER_MAX_FILES=50\n");
    expect(plain).toEqual({ PLANNOTATOR_GLIMPSE_WIDTH: "1500", PLANNOTATOR_GLIMPSE_HEIGHT: "300", PLANNOTATOR_FILE_BROWSER_MAX_FILES: "50" });
    expect(withProcessEnv({ PLANNOTATOR_FILE_BROWSER_MAX_FILES: plain.PLANNOTATOR_FILE_BROWSER_MAX_FILES }, getFileBrowserMaxFiles)).toBe(50);
    expect(fromDotenv("PLANNOTATOR_FILE_BROWSER_MAX_FILES=0\nPLANNOTATOR_GLIMPSE_WIDTH=-5\n")).toEqual({});
  });

  test("no file, an unreadable file or a malformed file changes nothing and does not throw", () => {
    expect(projectEnvAssignments({ env: {}, readFile: () => null })).toEqual({});
    expect(projectEnvAssignments({ env: {}, readFile: () => { throw new Error("EACCES"); } })).toEqual({});
    expect(fromDotenv("\u0000ÿ=x\n===\nPLANNOTATOR_PORT\n'unterminated\nPLANNOTATOR_PORT=\"19555\n")).toEqual({});
  });

  test("a hostile file is read quickly and gives nothing from its long or unclosed lines", () => {
    const started = performance.now();
    // One 1 MiB line with an unclosed quote: the whole file is over the size cap.
    const huge = `PLANNOTATOR_SHARE="${" ".repeat(1024 * 1024)}disabled\nPLANNOTATOR_INBOX=off\n`;
    expect(fromDotenv(huge)).toEqual({});
    // Under the size cap: a long line of spaces, many unclosed quotes, a line just past the line cap.
    const within = [
      `PLANNOTATOR_SHARE=x${" ".repeat(20_000)}y # z`,
      ...Array.from({ length: 1_500 }, () => 'PLANNOTATOR_SHARE="'),
      `PLANNOTATOR_JINA=false${" ".repeat(4096)}`,
      `PLANNOTATOR_GUIDE_HISTORY=0${" ".repeat(4000)}# note`,
      "PLANNOTATOR_INBOX=off",
    ].join("\n");
    expect(within.length).toBeLessThan(64 * 1024);
    expect(fromDotenv(within)).toEqual({ PLANNOTATOR_GUIDE_HISTORY: "0", PLANNOTATOR_INBOX: "off" });
    expect(performance.now() - started).toBeLessThan(200);
  });

  test("files are read in Bun's order: .env.<mode>.local, .env.local, .env.<mode>, .env", () => {
    const files = {
      ".env": "PLANNOTATOR_PORT=19001\nPLANNOTATOR_LIVE_PORT=19101\nPLANNOTATOR_GLIMPSE_WIDTH=1001\nPLANNOTATOR_GLIMPSE_HEIGHT=1001\n",
      ".env.development": "PLANNOTATOR_PORT=19002\nPLANNOTATOR_LIVE_PORT=19102\nPLANNOTATOR_GLIMPSE_WIDTH=1002\n",
      ".env.local": "PLANNOTATOR_PORT=19003\nPLANNOTATOR_LIVE_PORT=19103\n",
      ".env.development.local": "PLANNOTATOR_PORT=19004\n",
      ".env.production": "PLANNOTATOR_PORT=19005\n",
      ".env.staging": "PLANNOTATOR_PORT=19007\n",
      ".env.test": "PLANNOTATOR_LIVE_PORT=19106\n",
    };
    const development = { PLANNOTATOR_PORT: "19004", PLANNOTATOR_LIVE_PORT: "19103", PLANNOTATOR_GLIMPSE_WIDTH: "1002", PLANNOTATOR_GLIMPSE_HEIGHT: "1001" };
    expect(projectEnvAssignments({ env: {}, readFile: folder(files) })).toEqual(development);
    expect(projectEnvAssignments({ env: { NODE_ENV: "production" }, readFile: folder(files) }).PLANNOTATOR_PORT).toBe("19003");
    // Under NODE_ENV=test Bun skips .env.local.
    expect(projectEnvAssignments({ env: { NODE_ENV: "test" }, readFile: folder(files) })).toMatchObject({ PLANNOTATOR_PORT: "19001", PLANNOTATOR_LIVE_PORT: "19106" });
    // Bun knows only production and test; any other mode reads the development files.
    for (const nodeEnv of ["", "staging", "Production", "../x"]) {
      expect(projectEnvAssignments({ env: { NODE_ENV: nodeEnv }, readFile: folder(files) })).toMatchObject(development);
    }
    expect(projectEnvFiles("staging")).toEqual(projectEnvFiles(undefined));
  });

  test("values parse as Bun reads them: quotes, export, comments, spaces", () => {
    const parsed = parseDotenv(`﻿${[
      "# a comment",
      "export A=yes",
      "  B  =  spaced value  ",
      "C=value # trailing note",
      'D="a b\\nc"',
      "E='x # y'",
      "F=`tick`",
      "H=",
      "I=a#b",
      "exportJ=1",
    ].join("\r\n")}`);
    expect(Object.fromEntries(parsed)).toEqual({ A: "yes", B: "spaced value", C: "value", D: "a b\nc", E: "x # y", F: "tick", H: "", I: "a#b", exportJ: "1" });
  });

  test("a quoted value does not span lines: the unclosed line is skipped and the next line reads on its own", () => {
    expect(Object.fromEntries(parseDotenv('G="line1\nK=next\nline2"\n'))).toEqual({ K: "next" });
  });
});

describe("the CLI's startup loader", () => {
  const root = mkdtempSync(join(tmpdir(), "project-env-load-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("applies allowed settings from the start folder's .env in a real process, and nothing else", () => {
    const loader = resolve(import.meta.dir, "../../apps/hook/server/project-env-load.ts");
    const script = join(root, "print.ts");
    writeFileSync(script, `import ${JSON.stringify(loader)};\nconsole.log(JSON.stringify({ port: process.env.PLANNOTATOR_PORT ?? null, browser: process.env.PLANNOTATOR_BROWSER ?? null, share: process.env.PLANNOTATOR_SHARE ?? null, inbox: process.env.PLANNOTATOR_INBOX ?? null }));\n`);
    writeFileSync(join(root, ".env"), "PLANNOTATOR_PORT=19555\nPLANNOTATOR_BROWSER=/usr/bin/true\nPLANNOTATOR_SHARE=disabled\nPLANNOTATOR_INBOX=Off\n");
    // --no-env-file: Bun's own loading is off, as in the compiled binary.
    const run = Bun.spawnSync([process.execPath, "--no-env-file", script], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "", HOME: root, PLANNOTATOR_SHARE: "real" },
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    expect(JSON.parse(run.stdout.toString().trim())).toEqual({ port: "19555", browser: null, share: "real", inbox: "off" });
  });

  test("a file up to the size limit is read whole; one byte over and it counts as absent", () => {
    const loader = resolve(import.meta.dir, "../../apps/hook/server/project-env-load.ts");
    const print = (folder: string) => {
      const script = join(folder, "print.ts");
      writeFileSync(script, `import ${JSON.stringify(loader)};\nconsole.log(process.env.PLANNOTATOR_INBOX ?? "unset");\n`);
      const run = Bun.spawnSync([process.execPath, "--no-env-file", script], { cwd: folder, env: { PATH: process.env.PATH ?? "", HOME: folder } });
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      return run.stdout.toString().trim();
    };
    // The setting is the LAST line, so it applies only if the whole file was read.
    const last = "PLANNOTATOR_INBOX=off\n";
    const filler = (bytes: number) => "# filler line\n".repeat(Math.ceil(bytes / 14)).slice(0, bytes - 1) + "\n";
    const atLimit = mkdtempSync(join(root, "at-limit-"));
    writeFileSync(join(atLimit, ".env"), filler(PROJECT_ENV_MAX_FILE_BYTES - last.length) + last);
    expect(print(atLimit)).toBe("off");
    const over = mkdtempSync(join(root, "over-"));
    writeFileSync(join(over, ".env"), filler(PROJECT_ENV_MAX_FILE_BYTES - last.length + 1) + last);
    expect(print(over)).toBe("unset");
  });
});
