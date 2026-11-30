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
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { makeSelfSignedTls, type SelfSignedTls } from "../../tests/helpers/self-signed-tls";
import { fetchTrustingThisComputer, isCertificateError } from "./system-trusted-ca";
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
    const saved = process.env.CURL_CA_BUNDLE;
    process.env.CURL_CA_BUNDLE = certs.caFile;
    try {
      const r = await fetchLatestFromPage(pageUrl);
      expect(r).toEqual({ ok: true, release: { tag: "9.8.7" } });
    } finally {
      if (saved === undefined) delete process.env.CURL_CA_BUNDLE;
      else process.env.CURL_CA_BUNDLE = saved;
    }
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
