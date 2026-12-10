import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  dismissAllPresentations,
  hasActivePresentations,
  invokePresenterCommand,
  presentUrl,
  resolvePresenterCommand,
  takePresentation,
  trackPresentation,
  type ExternalPresentation,
  type PresenterRequest,
} from "./presenter";

const fixture = fileURLToPath(
  new URL("./test-fixtures/presenter-fixture.mjs", import.meta.url),
);
if (process.platform !== "win32") chmodSync(fixture, 0o755);

const scratch = mkdtempSync(join(tmpdir(), "plannotator-presenter-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The fixture's environment: the live PATH (to find node) plus its mode. */
function fixtureEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, ...extra };
}

const presentRequest = (kind: "plan" | "annotate" = "plan"): PresenterRequest => ({
  protocol: 1,
  action: "present",
  url: "http://localhost:4321",
  kind,
});

describe("resolvePresenterCommand", () => {
  test("config presenters default to Herdr-only", () => {
    const config = { presenter: { command: "/presenter" } };
    expect(resolvePresenterCommand(config, {})).toBeUndefined();
    expect(resolvePresenterCommand(config, { HERDR_ENV: "1" })).toBe(
      "/presenter",
    );
  });

  test("config may opt into all environments", () => {
    expect(
      resolvePresenterCommand(
        { presenter: { command: "/presenter", when: "always" } },
        {},
      ),
    ).toBe("/presenter");
  });

  test("the env override runs anywhere and an empty override disables config", () => {
    const config = {
      presenter: { command: "/configured", when: "always" as const },
    };
    expect(
      resolvePresenterCommand(config, {
        PLANNOTATOR_PRESENTER: "/explicit",
      }),
    ).toBe("/explicit");
    expect(
      resolvePresenterCommand(config, { PLANNOTATOR_PRESENTER: "" }),
    ).toBeUndefined();
  });

  test("no presenter configured means none is attempted", async () => {
    let invoked = false;
    const result = await presentUrl("http://localhost:3210", "plan", {
      config: {},
      env: {},
      invoke: async () => {
        invoked = true;
        return { ok: false, error: "unreachable" };
      },
    });
    expect(result).toEqual({ attempted: false, opened: false });
    expect(invoked).toBe(false);
  });
});

describe("presentUrl", () => {
  test("sends the exact protocol and dismisses the returned handle once", async () => {
    const requests: PresenterRequest[] = [];
    const timeouts: Array<number | undefined> = [];
    const result = await presentUrl("http://localhost:3210", "review", {
      config: {},
      env: { PLANNOTATOR_PRESENTER: "/presenter" },
      invoke: async (_command, request, options) => {
        requests.push(request);
        timeouts.push(options?.timeoutMs);
        return request.action === "present"
          ? {
              ok: true,
              response: {
                protocol: 1,
                ok: true,
                handle: { paneId: "pane-1" },
              },
            }
          : { ok: true, response: { protocol: 1, ok: true } };
      },
    });

    expect(result.opened).toBe(true);
    if (!result.opened) throw new Error("expected presentation");
    expect(await result.presentation.dismiss()).toEqual({ ok: true });
    expect(await result.presentation.dismiss()).toEqual({ ok: true });
    expect(requests).toEqual([
      {
        protocol: 1,
        action: "present",
        url: "http://localhost:3210",
        kind: "review",
      },
      {
        protocol: 1,
        action: "dismiss",
        handle: { paneId: "pane-1" },
      },
    ]);
    expect(timeouts).toEqual([15_000, 5_000]);
  });

  test("returns presenter failures as fallback-friendly values", async () => {
    const result = await presentUrl("http://localhost:3210", "plan", {
      config: {},
      env: { PLANNOTATOR_PRESENTER: "/presenter" },
      invoke: async () => ({ ok: false, error: "not available" }),
    });
    expect(result).toEqual({
      attempted: true,
      opened: false,
      error: "not available",
    });
  });

  test("reports a failed dismissal once even when cleanup is requested again", async () => {
    const errors: string[] = [];
    let dismissCalls = 0;
    const result = await presentUrl("http://localhost:3210", "plan", {
      config: {},
      env: { PLANNOTATOR_PRESENTER: "/presenter" },
      onDismissError: (error) => errors.push(error),
      invoke: async (_command, request) => {
        if (request.action === "present") {
          return {
            ok: true,
            response: {
              protocol: 1,
              ok: true,
              handle: { paneId: "pane-1" },
            },
          };
        }
        dismissCalls += 1;
        return { ok: false, error: "view close failed" };
      },
    });

    expect(result.opened).toBe(true);
    if (!result.opened) throw new Error("expected presentation");
    expect(await result.presentation.dismiss()).toEqual({
      ok: false,
      error: "view close failed",
    });
    expect(await result.presentation.dismiss()).toEqual({
      ok: false,
      error: "view close failed",
    });
    expect(dismissCalls).toBe(1);
    expect(errors).toEqual(["view close failed"]);
  });

  test("dismiss reuses the environment snapshot that created the handle", async () => {
    const env = {
      PLANNOTATOR_PRESENTER: "/presenter",
      HERDR_SOCKET_PATH: "/tmp/original.sock",
    };
    const socketPaths: Array<string | undefined> = [];
    const result = await presentUrl("http://localhost:3210", "plan", {
      config: {},
      env,
      invoke: async (_command, request, commandOptions) => {
        socketPaths.push(commandOptions?.env?.HERDR_SOCKET_PATH);
        return request.action === "present"
          ? {
              ok: true,
              response: {
                protocol: 1,
                ok: true,
                handle: { paneId: "pane-1" },
              },
            }
          : { ok: true, response: { protocol: 1, ok: true } };
      },
    });

    env.HERDR_SOCKET_PATH = "/tmp/replaced.sock";
    expect(result.opened).toBe(true);
    if (!result.opened) throw new Error("expected presentation");
    await result.presentation.dismiss();
    expect(socketPaths).toEqual([
      "/tmp/original.sock",
      "/tmp/original.sock",
    ]);
  });

  test("rejects a success response without a lifecycle handle", async () => {
    const result = await presentUrl("http://localhost:3210", "plan", {
      config: {},
      env: { PLANNOTATOR_PRESENTER: "/presenter" },
      invoke: async () => ({
        ok: true,
        response: { protocol: 1, ok: true },
      }),
    });
    expect(result).toEqual({
      attempted: true,
      opened: false,
      error: "presenter success response is missing handle",
    });
  });
});

describe("presentation ownership", () => {
  function fakePresentation(dismissed: string[], name: string): ExternalPresentation {
    return {
      handle: name,
      dismiss: async () => {
        dismissed.push(name);
        return { ok: true };
      },
    };
  }

  test("a server takes the presentation opened on its URL with a path or query", () => {
    const dismissed: string[] = [];
    const guide = fakePresentation(dismissed, "guide");
    trackPresentation("http://localhost:4100?guide=abc", guide);
    // Another port that merely shares the prefix is not this server's.
    expect(takePresentation("http://localhost:410")).toBeUndefined();
    expect(takePresentation("http://localhost:4100")).toBe(guide);
    expect(takePresentation("http://localhost:4100")).toBeUndefined();
    expect(dismissed).toEqual([]);
  });

  test("a second presentation on the same URL dismisses the first", async () => {
    const dismissed: string[] = [];
    trackPresentation("http://localhost:4200", fakePresentation(dismissed, "first"));
    trackPresentation("http://localhost:4200", fakePresentation(dismissed, "second"));
    expect(dismissed).toEqual(["first"]);
    await dismissAllPresentations();
    expect(dismissed).toEqual(["first", "second"]);
    expect(hasActivePresentations()).toBe(false);
  });

  // A signal can arrive while the presenter is still opening the pane.
  test("dismissing everything waits for a present still in flight", async () => {
    const requests: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const presenting = presentUrl("http://localhost:4300", "annotate", {
      config: {},
      env: { PLANNOTATOR_PRESENTER: "/presenter" },
      invoke: async (_command, request) => {
        requests.push(request.action);
        if (request.action === "present") {
          await gate;
          return { ok: true, response: { protocol: 1, ok: true, handle: "pane-9" } };
        }
        return { ok: true, response: { protocol: 1, ok: true } };
      },
    });
    const dismissing = dismissAllPresentations();
    release();
    await dismissing;
    await presenting;
    expect(requests).toEqual(["present", "dismiss"]);
  });
});

describe.skipIf(process.platform === "win32")(
  "presenter subprocess boundaries",
  () => {
    test("round-trips one JSON record without a shell", async () => {
      const result = await invokePresenterCommand(fixture, presentRequest("annotate"), {
        env: fixtureEnv(),
      });
      expect(result).toEqual({
        ok: true,
        response: {
          protocol: 1,
          ok: true,
          handle: {
            fixture: "http://localhost:4321",
            kind: "annotate",
          },
        },
      });
    });

    test("a real presenter sees the present request, then a dismiss with its own handle", async () => {
      const log = join(scratch, "requests.jsonl");
      const result = await presentUrl("http://localhost:4321", "plan", {
        config: {},
        env: fixtureEnv({
          PLANNOTATOR_PRESENTER: fixture,
          PLANNOTATOR_TEST_PRESENTER_LOG: log,
        }),
      });
      expect(result.opened).toBe(true);
      if (!result.opened) throw new Error("expected presentation");
      expect(await result.presentation.dismiss()).toEqual({ ok: true });
      const lines = readFileSync(log, "utf8").trim().split("\n");
      expect(lines).toEqual([
        '{"protocol":1,"action":"present","url":"http://localhost:4321","kind":"plan"}',
        '{"protocol":1,"action":"dismiss","handle":{"fixture":"http://localhost:4321","kind":"plan"}}',
      ]);
    });

    test("bounds execution time", async () => {
      const result = await invokePresenterCommand(fixture, presentRequest(), {
        timeoutMs: 25,
        env: fixtureEnv({ PLANNOTATOR_TEST_PRESENTER_MODE: "hang" }),
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected timeout");
      expect(result.error).toContain("timed out");
    });

    test("cancels a pending presenter process", async () => {
      const cancellation = new AbortController();
      const pending = invokePresenterCommand(fixture, presentRequest(), {
        signal: cancellation.signal,
        env: fixtureEnv({ PLANNOTATOR_TEST_PRESENTER_MODE: "hang" }),
      });
      cancellation.abort();

      const result = await pending;
      expect(result).toEqual({
        ok: false,
        error: "presenter cancelled",
      });
    });

    test("caps combined stdout and stderr", async () => {
      const result = await invokePresenterCommand(fixture, presentRequest(), {
        maxOutputBytes: 1024,
        env: fixtureEnv({ PLANNOTATOR_TEST_PRESENTER_MODE: "flood" }),
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected output cap");
      expect(result.error).toContain("exceeded 1024 bytes");
    });

    test("rejects output that is not JSON", async () => {
      const result = await invokePresenterCommand(fixture, presentRequest(), {
        env: fixtureEnv({ PLANNOTATOR_TEST_PRESENTER_MODE: "invalid" }),
      });
      expect(result).toEqual({ ok: false, error: "presenter returned invalid JSON" });
    });

    test("surfaces structured presenter errors", async () => {
      const result = await invokePresenterCommand(fixture, presentRequest(), {
        env: fixtureEnv({ PLANNOTATOR_TEST_PRESENTER_MODE: "failure" }),
      });
      expect(result).toEqual({
        ok: false,
        error: "fixture_failed: fixture refused",
      });
    });
  },
);
