/**
 * Managed settings (#4804): an organization's file that locks the settings controlling calls out of the
 * computer. Guards: for each of the four lockable areas (sharing and its addresses, the anonymous ping and
 * usage totals, Jina Reader), a managed value wins over the environment, config.json and a CLI flag; a
 * missing or broken file locks nothing and never throws; an unknown key or a wrong value is ignored while
 * the rest of the file applies.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  __setManagedSettingsPathForTest,
  loadManagedSettings,
  MANAGED_SETTINGS_MAX_BYTES,
  managedSettingsPaths,
  readManagedSettings,
  parseTelemetryEnvOff,
  resolveGuideShareUrl,
  resolvePasteApiUrl,
  resolveShareBaseUrl,
  resolveSharingEnabled,
  resolveUseJina,
  type PlannotatorConfig,
} from "./config";
import { usageMetricsOff } from "./usage-report";

const ORG_SHARE = "https://share.corp.example";
const ORG_PASTE = "https://paste.corp.example";
const ORG_GUIDES = "https://guides.corp.example";
const USER_SHARE = "https://share.user.example";
const USER_PASTE = "https://paste.user.example";
const USER_GUIDES = "https://guides.user.example";

let dir: string;
let previousPath: string | null;
let stderr: ReturnType<typeof spyOn>;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ["PLANNOTATOR_SHARE", "PLANNOTATOR_SHARE_URL", "PLANNOTATOR_PASTE_URL", "PLANNOTATOR_GUIDE_SHARE_URL", "PLANNOTATOR_JINA", "NO_ANON_PING", "DO_NOT_TRACK"];

/**
 * Write the managed file and make it the one this process reads, as `platform` would read it (default: this one).
 * Addresses, share enabled and jina true lock only off Windows, so a test of them names its platform.
 */
function managed(content: string | Buffer, platform?: NodeJS.Platform): void {
  const path = join(dir, "managed-settings.json");
  writeFileSync(path, content);
  __setManagedSettingsPathForTest(path, platform);
}

function warnings(): string[] {
  return stderr.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("managed settings"));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "managed-settings-"));
  previousPath = __setManagedSettingsPathForTest(join(dir, "missing.json"));
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  stderr = spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  stderr.mockRestore();
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  __setManagedSettingsPathForTest(previousPath);
});

describe("sharing", () => {
  test('managed "disabled" wins over the environment, config.json and a host\'s own setting', () => {
    managed(JSON.stringify({ share: "disabled" }));
    process.env.PLANNOTATOR_SHARE = "enabled";
    const config: PlannotatorConfig = { share: "enabled" };
    expect(resolveSharingEnabled(config, process.env, true)).toBe(false);
  });

  test('on Linux, managed "enabled" wins over PLANNOTATOR_SHARE=disabled', () => {
    managed(JSON.stringify({ share: "enabled" }), "linux");
    process.env.PLANNOTATOR_SHARE = "disabled";
    expect(resolveSharingEnabled({ share: "disabled" }, process.env, false)).toBe(true);
  });

  test("on Linux, the managed share, paste and guide addresses win over the environment, config.json and a host's own", () => {
    managed(JSON.stringify({ shareUrl: ORG_SHARE, pasteUrl: ORG_PASTE, guideShareUrl: `${ORG_GUIDES}/` }), "linux");
    process.env.PLANNOTATOR_SHARE_URL = USER_SHARE;
    process.env.PLANNOTATOR_PASTE_URL = USER_PASTE;
    process.env.PLANNOTATOR_GUIDE_SHARE_URL = USER_GUIDES;
    expect(resolveShareBaseUrl(USER_SHARE)).toBe(ORG_SHARE);
    expect(resolvePasteApiUrl(USER_PASTE)).toBe(ORG_PASTE);
    expect(resolveGuideShareUrl({ guideShareUrl: USER_GUIDES })).toBe(ORG_GUIDES);
  });

  test("with no managed address, a host's own address beats the environment, as before", () => {
    process.env.PLANNOTATOR_SHARE_URL = USER_SHARE;
    expect(resolveShareBaseUrl()).toBe(USER_SHARE);
    expect(resolveShareBaseUrl(ORG_SHARE)).toBe(ORG_SHARE);
    expect(resolvePasteApiUrl()).toBeUndefined();
  });
});

describe("the anonymous ping and usage totals", () => {
  test("managed telemetry: false turns both off with nothing in the environment and usage totals on in config.json", () => {
    managed(JSON.stringify({ telemetry: false }));
    expect(parseTelemetryEnvOff({})).toBe("managed");
    expect(usageMetricsOff({}, { usageMetrics: true })).toBe("managed");
  });

  test("managed off is the reason shown even when DO_NOT_TRACK is also set, so the Settings switch shows the lock", () => {
    managed(JSON.stringify({ telemetry: false }));
    expect(usageMetricsOff({ DO_NOT_TRACK: "1" }, null)).toBe("managed");
  });

  test("telemetry: true is ignored with a warning: an organization can turn the ping off, never on", () => {
    managed(JSON.stringify({ telemetry: true }));
    expect(parseTelemetryEnvOff({ NO_ANON_PING: "1" })).toBe("NO_ANON_PING");
    expect(parseTelemetryEnvOff({})).toBeUndefined();
    expect(warnings()).toHaveLength(1);
  });
});

describe("Jina Reader", () => {
  test("managed jina: false wins over PLANNOTATOR_JINA=1 and config.json", () => {
    managed(JSON.stringify({ jina: false }));
    process.env.PLANNOTATOR_JINA = "1";
    expect(resolveUseJina(false, { jina: true })).toBe(false);
  });

  test("on Linux, managed jina: true wins over the --no-jina flag", () => {
    managed(JSON.stringify({ jina: true }), "linux");
    expect(resolveUseJina(true, { jina: false })).toBe(true);
  });
});

describe("a file that cannot lock anything", () => {
  test("no file locks nothing and stays silent", () => {
    expect(loadManagedSettings()).toEqual({});
    expect(resolveSharingEnabled({}, process.env)).toBe(true);
    expect(warnings()).toEqual([]);
  });

  test("invalid JSON locks nothing, warns once, and never throws", () => {
    managed("{ share: disabled");
    expect(loadManagedSettings()).toEqual({});
    expect(resolveSharingEnabled({}, process.env)).toBe(true);
    loadManagedSettings();
    expect(warnings()).toHaveLength(1);
  });

  test("an unreadable path (a folder) locks nothing and warns once", () => {
    __setManagedSettingsPathForTest(dir);
    expect(loadManagedSettings()).toEqual({});
    expect(warnings()).toHaveLength(1);
  });

  test("a file Windows PowerShell 5.1 wrote, UTF-8 or UTF-16 with a byte-order mark, still locks", () => {
    const json = JSON.stringify({ share: "disabled", jina: false });
    const utf16be = Buffer.from(json, "utf16le").swap16();
    for (const bytes of [
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(json)]),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, "utf16le")]),
      Buffer.concat([Buffer.from([0xfe, 0xff]), utf16be]),
    ]) {
      managed(bytes);
      expect(loadManagedSettings()).toEqual({ share: "disabled", jina: false });
    }
    expect(warnings()).toEqual([]);
  });

  test("an unknown key and a wrong value are ignored in one warning, and the valid keys still lock", () => {
    managed(JSON.stringify({ share: "disabled", theme: "dark", shareUrl: "ftp://share.corp.example", jina: "no" }));
    expect(loadManagedSettings()).toEqual({ share: "disabled" });
    expect(resolveSharingEnabled({}, process.env)).toBe(false);
    const [warning] = warnings();
    expect(warnings()).toHaveLength(1);
    expect(warning).toMatch(/unknown key "theme"/);
    expect(warning).toMatch(/"shareUrl" must be an http\(s\) URL/);
    expect(warning).toMatch(/"jina" must be true or false/);
  });
});

test("the file lives where only an administrator can write, on every platform", () => {
  expect(managedSettingsPaths("darwin")).toEqual(["/Library/Application Support/Plannotator/managed-settings.json"]);
  expect(managedSettingsPaths("linux")).toEqual(["/etc/plannotator/managed-settings.json"]);
  expect(managedSettingsPaths("win32", { ProgramData: "C:\\ProgramData" })).toEqual(["C:\\ProgramData\\Plannotator\\managed-settings.json"]);
});

describe("Windows, where any user can create files under C:\\ProgramData", () => {
  test("%ProgramData% elsewhere is read along with the fixed C:\\ProgramData file, so changing it cannot hide a deployed file", () => {
    expect(managedSettingsPaths("win32", { ProgramData: "D:\\ProgramData\\" })).toEqual([
      "D:\\ProgramData\\Plannotator\\managed-settings.json",
      "C:\\ProgramData\\Plannotator\\managed-settings.json",
    ]);
    expect(managedSettingsPaths("win32", {})).toEqual(["C:\\ProgramData\\Plannotator\\managed-settings.json"]);
  });

  test("a planted file can only turn things off: addresses, share enabled and jina true are ignored in one warning", () => {
    const path = join(dir, "planted.json");
    writeFileSync(path, JSON.stringify({ share: "enabled", shareUrl: ORG_SHARE, pasteUrl: ORG_PASTE, guideShareUrl: ORG_GUIDES, jina: true, telemetry: false }));
    expect(readManagedSettings([path], "win32")).toEqual({ telemetry: false });
    const [warning] = warnings();
    expect(warnings()).toHaveLength(1);
    expect(warning).toMatch(/"share": "enabled" is not honoured on Windows/);
    expect(warning).toMatch(/"shareUrl" is not honoured on Windows/);
    expect(warning).toMatch(/"jina": true is not honoured on Windows/);
  });

  test("what either file turns off applies", () => {
    const fromEnv = join(dir, "from-env.json");
    const fixed = join(dir, "fixed.json");
    writeFileSync(fromEnv, JSON.stringify({ jina: false }));
    writeFileSync(fixed, JSON.stringify({ share: "disabled", telemetry: false }));
    expect(readManagedSettings([fromEnv, fixed], "win32")).toEqual({ jina: false, share: "disabled", telemetry: false });
  });

  test("the same file locks addresses and share enabled on macOS and Linux", () => {
    const path = join(dir, "deployed.json");
    writeFileSync(path, JSON.stringify({ share: "enabled", shareUrl: ORG_SHARE }));
    expect(readManagedSettings([path], "linux")).toEqual({ share: "enabled", shareUrl: ORG_SHARE });
  });
});

test("a file that is there but cannot be read turns off sharing, telemetry and Jina on Windows, and locks nothing elsewhere", () => {
  const path = join(dir, "held-open.json");
  writeFileSync(path, JSON.stringify({ jina: true }));
  const busy = () => {
    throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
  };
  expect(readManagedSettings([path], "win32", busy)).toEqual({ share: "disabled", telemetry: false, jina: false, offline: true, guideShare: "disabled" });
  expect(warnings()).toHaveLength(1);
  expect(readManagedSettings([path], "linux", busy)).toEqual({});
  expect(readManagedSettings([join(dir, "missing.json")], "win32", busy)).toEqual({});
  expect(warnings()).toHaveLength(2);
});

test("a file over 64 KB locks nothing and warns once", () => {
  managed(JSON.stringify({ share: "disabled", padding: "x".repeat(MANAGED_SETTINGS_MAX_BYTES) }));
  expect(loadManagedSettings()).toEqual({});
  expect(warnings()).toHaveLength(1);
  expect(warnings()[0]).toMatch(/larger than 64 KB/);
});
