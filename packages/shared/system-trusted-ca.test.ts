/**
 * #2701: behind a company proxy that inspects HTTPS, `plannotator update`
 * stopped at its release check with "self signed certificate in certificate
 * chain" (and the Call flow install at its download), although the proxy's
 * root was in the computer's store: Bun's fetch trusts its own roots only. A
 * stand-in serves over HTTPS with a certificate from a private root made per
 * run, playing the proxy; the root reaches "this computer's roots" through
 * CURL_CA_BUNDLE, which systemTrustedCa reads like the system store.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { makeSelfSignedTls, signLeaf, type SelfSignedTls } from "../../tests/helpers/self-signed-tls";
import { childTrustingThisComputer, fetchTrustingThisComputer, isCertificateError } from "./system-trusted-ca";
import { fetchLatestFromPage } from "./update-check";

describe.skipIf(process.platform === "win32")("a certificate from a root only this computer trusts (#2701)", () => {
  let root: string;
  let certs: SelfSignedTls;
  let server: ReturnType<typeof Bun.serve>;
  let pageUrl: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "plannotator-system-ca-"));
    mkdirSync(join(root, "certs"));
    certs = makeSelfSignedTls(join(root, "certs"));
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      tls: { cert: certs.cert, key: certs.key },
      fetch: () => new Response(null, { status: 302, headers: { location: "/backnotprop/plannotator/releases/tag/v9.8.7" } }),
    });
    pageUrl = `https://127.0.0.1:${server.port}/backnotprop/plannotator/releases/latest`;
  });
  afterAll(() => {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("without this computer's roots the check fails on the certificate, as reported", async () => {
    const r = await fetchLatestFromPage(pageUrl, fetch);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.error).toMatch(/certificate/i);
  });

  test("the release check asks again with this computer's roots and reads the version", async () => {
    // Sealed off from the machine: no real ~/.curlrc (HOME, CURL_HOME and
    // XDG_CONFIG_HOME are the temp dir) and no real system store (a stand-in
    // for tls.getCACertificates, so nothing reads the Keychain). The private
    // root arrives only through CURL_CA_BUNDLE.
    const keys = ["CURL_CA_BUNDLE", "HOME", "CURL_HOME", "XDG_CONFIG_HOME"] as const;
    const saved = keys.map((k) => process.env[k]);
    const tlsModule = tls as { getCACertificates?: (kind: string) => string[] };
    const savedGet = tlsModule.getCACertificates;
    const asked: string[] = [];
    process.env.CURL_CA_BUNDLE = certs.caFile;
    for (const k of ["HOME", "CURL_HOME", "XDG_CONFIG_HOME"] as const) process.env[k] = root;
    tlsModule.getCACertificates = (kind: string) => (asked.push(kind), kind === "system" ? [] : [...tls.rootCertificates]);
    try {
      const r = await fetchLatestFromPage(pageUrl);
      expect(r).toEqual({ ok: true, release: { tag: "9.8.7" } });
      expect(asked).toContain("system");
    } finally {
      tlsModule.getCACertificates = savedGet;
      keys.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k];
        else process.env[k] = saved[i];
      });
    }
  });

  describe("verification stays on with the private root trusted", () => {
    const withRoot = () => [...tls.rootCertificates, certs.caPem];
    const counted = () => {
      let calls = 0;
      const f = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => (calls++, fetch(input, init))) as typeof fetch;
      return { f, calls: () => calls };
    };
    const serveWith = (leaf: { cert: string; key: string }) =>
      Bun.serve({ hostname: "127.0.0.1", port: 0, tls: { cert: leaf.cert, key: leaf.key }, fetch: () => new Response("ok") });

    test("the right name and dates pass once the root is added", async () => {
      const { f, calls } = counted();
      const res = await fetchTrustingThisComputer(f, withRoot)(pageUrl, { method: "HEAD", redirect: "manual" });
      expect(res.status).toBe(302);
      expect(calls()).toBe(2);
    });

    test("a certificate for another name is still refused after the retry", async () => {
      const wrongName = serveWith(signLeaf(join(root, "certs"), "wrong-name", { san: "DNS:other.example" }));
      try {
        const { f, calls } = counted();
        const error = await fetchTrustingThisComputer(f, withRoot)(`https://127.0.0.1:${wrongName.port}/`).then(() => null, (e: unknown) => e);
        expect(isCertificateError(error)).toBe(true);
        expect(calls()).toBe(2);
      } finally {
        wrongName.stop(true);
      }
    });

    test("an expired certificate is still refused after the retry", async () => {
      const expired = serveWith(signLeaf(join(root, "certs"), "expired", { san: "IP:127.0.0.1", startDate: "20200101000000Z", endDate: "20200102000000Z" }));
      try {
        const { f, calls } = counted();
        const error = await fetchTrustingThisComputer(f, withRoot)(`https://127.0.0.1:${expired.port}/`).then(() => null, (e: unknown) => e);
        expect(isCertificateError(error)).toBe(true);
        expect(calls()).toBe(2);
      } finally {
        expired.stop(true);
      }
    });
  });

  test("a computer that adds no roots fails as before, asked once", async () => {
    let asked = 0;
    const f = fetchTrustingThisComputer(fetch, () => (asked++, null));
    const error = await f(pageUrl, { method: "HEAD", redirect: "manual" }).then(() => null, (e: unknown) => e);
    expect(isCertificateError(error)).toBe(true);
    expect(asked).toBe(1);
  });

  test("a root that is not the proxy's does not let it through", async () => {
    const f = fetchTrustingThisComputer(fetch, () => [...tls.rootCertificates]);
    const error = await f(pageUrl, { method: "HEAD", redirect: "manual" }).then(() => null, (e: unknown) => e);
    expect(isCertificateError(error)).toBe(true);
  });
});

describe("fetchTrustingThisComputer only retries a certificate error (#2701)", () => {
  const failing = (err: Error & { code?: string }) => {
    const calls: Array<RequestInit | undefined> = [];
    const f = (async (_input: unknown, init?: RequestInit) => {
      calls.push(init);
      if (calls.length === 1) throw err;
      return new Response("ok");
    }) as unknown as typeof fetch;
    return { f, calls };
  };

  test("a revoked chain is never retried, whatever the roots", async () => {
    const { f, calls } = failing(Object.assign(new Error("certificate revoked"), { code: "CERT_REVOKED" }));
    const error = await fetchTrustingThisComputer(f, () => ["root"])("https://example.invalid/").then(() => null, (e: unknown) => e);
    expect((error as Error).message).toBe("certificate revoked");
    expect(calls).toHaveLength(1);
  });

  test("a network error is not a certificate error and is not retried", async () => {
    const { f, calls } = failing(Object.assign(new Error("Unable to connect"), { code: "ConnectionRefused" }));
    await fetchTrustingThisComputer(f, () => ["root"])("https://example.invalid/").catch(() => {});
    expect(calls).toHaveLength(1);
  });

  test("the retry keeps the caller's options and adds the roots", async () => {
    const { f, calls } = failing(Object.assign(new Error("self signed certificate in certificate chain"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }));
    const res = await fetchTrustingThisComputer(f, () => ["root-a", "root-b"])("https://example.invalid/", { method: "HEAD" });
    expect(await res.text()).toBe("ok");
    expect(calls[1]).toMatchObject({ method: "HEAD", tls: { ca: ["root-a", "root-b"] } });
  });
});

/**
 * Call flow's `npm ci` runs on Node, which never reads this computer's store:
 * behind the same proxy it failed one step after the download. A fake npm
 * fails as npm does on the proxy's certificate unless NODE_EXTRA_CA_CERTS
 * names a file holding the proxy's root.
 */
describe.skipIf(process.platform === "win32")("npm gets this computer's roots after a certificate error (#2701)", () => {
  const ROOT = "-----BEGIN CERTIFICATE-----\nPROXY-ROOT-STAND-IN\n-----END CERTIFICATE-----";
  let dir: string;
  let npm: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "plannotator-fake-npm-"));
    npm = join(dir, "npm");
    writeFileSync(npm, [
      "#!/bin/sh",
      'if [ -n "$NODE_EXTRA_CA_CERTS" ] && grep -q PROXY-ROOT-STAND-IN "$NODE_EXTRA_CA_CERTS"; then echo "installed $KEEP"; exit 0; fi',
      'echo "${FAIL:-npm error code SELF_SIGNED_CERT_IN_CHAIN}" >&2',
      "exit 1",
      "",
    ].join("\n"));
    chmodSync(npm, 0o755);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** This process's env without a NODE_EXTRA_CA_CERTS of its own. */
  const base = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
    delete env.NODE_EXTRA_CA_CERTS;
    return env;
  };
  const runner = () => {
    const seen: Array<string | undefined> = [];
    const attempt = async (env: NodeJS.ProcessEnv) => {
      seen.push(env.NODE_EXTRA_CA_CERTS);
      const r = spawnSync(npm, ["ci"], { env, encoding: "utf-8" });
      return { exitCode: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
    };
    return { attempt, seen };
  };

  test("npm ci is run once more with the roots in a private temp file, removed after", async () => {
    let asked = 0;
    const child = childTrustingThisComputer(() => (asked++, ["bun-root", ROOT]));
    const { attempt, seen } = runner();
    const r = await child.run(attempt, base({ KEEP: "caller-env-kept" }));
    expect(r).toMatchObject({ exitCode: 0, stdout: "installed caller-env-kept\n" });
    expect(seen[0]).toBeUndefined();
    const caFile = seen[1]!;
    expect(readFileSync(caFile, "utf-8")).toBe(`bun-root\n${ROOT}\n`);
    expect(statSync(caFile).mode & 0o777).toBe(0o600);
    // npm rebuild after it starts with the roots, asked once.
    expect((await child.run(attempt, base())).exitCode).toBe(0);
    expect(seen[2]).toBe(caFile);
    expect(asked).toBe(1);
    child.dispose();
    expect(existsSync(caFile)).toBe(false);
  });

  test("a failure that is not a certificate's is not run again", async () => {
    const child = childTrustingThisComputer(() => [ROOT]);
    const { attempt, seen } = runner();
    const r = await child.run(attempt, base({ FAIL: "npm error code E404" }));
    expect(r.exitCode).toBe(1);
    expect(seen).toHaveLength(1);
  });

  test("a revoked certificate is not run again", async () => {
    const child = childTrustingThisComputer(() => [ROOT]);
    const { attempt, seen } = runner();
    await child.run(attempt, base({ FAIL: "npm error code CERT_REVOKED" }));
    expect(seen).toHaveLength(1);
  });

  test("a computer that adds no roots fails as before, with no file written", async () => {
    const child = childTrustingThisComputer(() => null);
    const { attempt, seen } = runner();
    const r = await child.run(attempt, base());
    expect(r.stderr).toContain("SELF_SIGNED_CERT_IN_CHAIN");
    expect(seen).toEqual([undefined]);
  });
});
