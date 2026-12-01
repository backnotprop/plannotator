/**
 * This computer's trusted roots, for a retry after a certificate error.
 *
 * Plannotator's own fetch trusts Bun's built-in roots only. A network that
 * inspects HTTPS with its own root (a company proxy) fails them with "self
 * signed certificate in certificate chain" or "unable to get local issuer
 * certificate", although that root is in this computer's store, which the
 * browser, curl and PowerShell already trust. So a download that fails on a
 * certificate is tried once more with Bun's roots plus this computer's
 * (systemTrustedCa). Verification stays on: only roots this computer already
 * trusts are added, and a revoked chain (Bun refuses the leaked eMudhra keys,
 * CERT_REVOKED, whatever the roots) is never retried.
 *
 * Used by the update's downloads (packages/server/update-prepare.ts), the
 * release check before an update (update-check.ts) and the Call flow install
 * (call-flow.ts), whose downloads are also checked against pinned SHA-512s;
 * its `npm ci` gets the same roots through NODE_EXTRA_CA_CERTS
 * (childTrustingThisComputer). Node-only (node:tls, node:fs, node:crypto), vendored to Pi.
 */

import { X509Certificate } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";

/** emSign ECC Root CA - G3 (SHA-256). Bun 1.4.4 dropped it; the certificate retry never takes it back from this computer's store. */
export const EMSIGN_ECC_G3_SHA256 = "86:A1:EC:BA:08:9C:4A:8D:3B:BE:27:34:C6:12:BA:34:1D:81:3E:04:3C:F9:E8:A8:62:CD:5C:57:A3:6B:BE:6B";

/** An error's string `code` (ENOSPC, SELF_SIGNED_CERT_IN_CHAIN, …), if it has one. */
export function errorCode(err: unknown): string | undefined {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** The server's certificate was refused (verify codes: no trusted issuer, self-signed, revoked, expired, wrong host). */
export function isCertificateError(err: unknown): boolean {
  if (/CERT|SELF_SIGNED|ISSUER|LEAF_SIGNATURE/.test(errorCode(err) ?? "")) return true;
  return err instanceof Error && /certificate/i.test(err.message);
}

export function isRevokedError(err: unknown): boolean {
  return errorCode(err) === "CERT_REVOKED" || (err instanceof Error && /certificate revoked/i.test(err.message));
}

/** A CA file read for the retry is at most this big (a full system bundle is about 220 KB). */
const MAX_CA_FILE_BYTES = 4 * 1024 * 1024;
/** All the files of a `capath` directory together are read up to this. */
const MAX_CA_DIR_BYTES = 16 * 1024 * 1024;
const MAX_CURLRC_BYTES = 64 * 1024;
const PEM_CERT_RE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** The certificates in a PEM file; [] when it is missing, unreadable, not a file, or over `cap`. */
export function readPemFile(path: string, cap: number = MAX_CA_FILE_BYTES): string[] {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > cap) return [];
    return readFileSync(path, "utf-8").match(PEM_CERT_RE) ?? [];
  } catch {
    return [];
  }
}

function readPemDir(path: string): string[] {
  const out: string[] = [];
  let budget = MAX_CA_DIR_BYTES;
  let names: string[];
  try {
    names = readdirSync(path);
  } catch {
    return out;
  }
  for (const name of names) {
    const file = join(path, name);
    let size: number;
    try {
      size = statSync(file).size;
    } catch {
      continue;
    }
    if (size > budget) break;
    budget -= size;
    out.push(...readPemFile(file));
  }
  return out;
}

/**
 * The `cacert` and `capath` of the .curlrc curl reads ($CURL_HOME, then
 * $XDG_CONFIG_HOME, then $HOME; the first that exists), the last of each.
 * Only absolute paths (a leading `~/` is the home dir).
 */
function curlrcCaPaths(env: NodeJS.ProcessEnv): { cacert?: string; capath?: string } {
  for (const dir of [env.CURL_HOME, env.XDG_CONFIG_HOME, env.HOME]) {
    if (!dir) continue;
    const rc = join(dir, ".curlrc");
    let text: string;
    try {
      const st = statSync(rc);
      if (!st.isFile() || st.size > MAX_CURLRC_BYTES) return {};
      text = readFileSync(rc, "utf-8");
    } catch {
      continue;
    }
    const found: { cacert?: string; capath?: string } = {};
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:--)?(cacert|capath)(?:\s*[=:]\s*|\s+)(.+?)\s*$/.exec(line);
      if (!m) continue;
      let value = m[2]!;
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/\\(.)/g, "$1");
      if (value.startsWith("~/") && env.HOME) value = join(env.HOME, value.slice(2));
      if (value.startsWith("/")) found[m[1] as "cacert" | "capath"] = value;
    }
    return found;
  }
  return {};
}

/**
 * The certificates only curl read on main: $CURL_CA_BUNDLE, and `cacert` /
 * `capath` in ~/.curlrc. A machine whose company root lives only there
 * updated through curl before; the retry reads them too.
 */
export function curlCaCertificates(env: NodeJS.ProcessEnv = process.env): string[] {
  const rc = curlrcCaPaths(env);
  const bundle = env.CURL_CA_BUNDLE?.trim();
  return [
    ...(bundle ? readPemFile(bundle) : []),
    ...(rc.cacert ? readPemFile(rc.cacert) : []),
    ...(rc.capath ? readPemDir(rc.capath) : []),
  ];
}

/** False for emSign ECC Root CA - G3 (and for anything that is not a certificate). */
export function notG3(pem: string): boolean {
  try {
    return new X509Certificate(pem).fingerprint256 !== EMSIGN_ECC_G3_SHA256;
  } catch {
    return false;
  }
}

/**
 * The roots for the retry after a certificate error: Bun's own (with
 * NODE_EXTRA_CA_CERTS) plus this computer's. On macOS those are the
 * keychains' trusted certificates, where a company's management profile puts
 * its root; on Linux, /etc/ssl/certs, which update-ca-certificates fills; on
 * Windows, the certificate store a company's policy fills. Plus what only
 * curl read (curlCaCertificates). Never emSign ECC Root CA - G3. Null when
 * nothing is added. Read only on that retry, never on the normal path.
 */
export function systemTrustedCa(
  get: ((kind: string) => string[]) | undefined = (tls as { getCACertificates?: (kind: string) => string[] }).getCACertificates,
  env: NodeJS.ProcessEnv = process.env,
): string[] | null {
  let base: string[] = [...tls.rootCertificates];
  let system: string[] = [];
  if (typeof get === "function") {
    try {
      system = get("system");
      base = get("default");
    } catch {}
  }
  const added = [...system, ...curlCaCertificates(env)].filter(notG3);
  return added.length > 0 ? [...base, ...added] : null;
}

/**
 * `fetch` that, after a certificate error (never a revoked chain), asks once
 * more with Bun's roots plus this computer's (#2701). The roots are read only
 * then, once per wrapper. Any other error, or a computer that adds no roots,
 * fails as it did.
 */
export function fetchTrustingThisComputer(
  f: typeof fetch = fetch,
  systemCa: () => string[] | null = () => systemTrustedCa(),
): typeof fetch {
  let roots: string[] | null | undefined;
  const ca = () => (roots === undefined ? (roots = systemCa()) : roots);
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    try {
      return await f(input, init);
    } catch (err) {
      if (!isCertificateError(err) || isRevokedError(err)) throw err;
      const added = ca();
      if (!added) throw err;
      return f(input, { ...init, tls: { ca: added } } as RequestInit);
    }
  }) as typeof fetch;
}

/** npm's words for a refused certificate (its error code, or Node's message); never a revoked one. */
export function isChildCertificateFailure(output: string): boolean {
  if (/CERT_REVOKED|certificate revoked/i.test(output)) return false;
  return /SELF_SIGNED|UNABLE_TO_GET_ISSUER|UNABLE_TO_VERIFY_LEAF|\bCERT_[A-Z_]+|certificate/i.test(output);
}

interface ChildResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * The same retry for a Node child (npm): Node trusts its own roots and never
 * reads this computer's store, so behind a company proxy `npm ci` fails on
 * the certificate just as the download did (#2701). After such a failure the
 * child runs once more with NODE_EXTRA_CA_CERTS naming a temp file of Bun's
 * roots plus this computer's (systemTrustedCa; Bun's include the caller's own
 * NODE_EXTRA_CA_CERTS). Node adds those to its roots; verification stays on.
 * Later runs through the same object keep the file; `dispose` removes it.
 */
export function childTrustingThisComputer(systemCa: () => string[] | null = () => systemTrustedCa()) {
  let caDir: string | null = null;
  let caFile: string | null = null;
  const withRoots = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => (caFile ? { ...env, NODE_EXTRA_CA_CERTS: caFile } : env);
  return {
    async run<R extends ChildResult>(attempt: (env: NodeJS.ProcessEnv) => Promise<R>, env: NodeJS.ProcessEnv = process.env): Promise<R> {
      const first = await attempt(withRoots(env));
      if (first.exitCode === 0 || caFile || !isChildCertificateFailure(`${first.stderr}\n${first.stdout}`)) return first;
      const roots = systemCa();
      if (!roots) return first;
      caDir = mkdtempSync(join(tmpdir(), "plannotator-roots-"));
      caFile = join(caDir, "roots.pem");
      writeFileSync(caFile, `${roots.join("\n")}\n`, { mode: 0o600 });
      return await attempt(withRoots(env));
    },
    dispose(): void {
      if (!caDir) return;
      try {
        rmSync(caDir, { recursive: true, force: true });
      } catch {}
      caDir = caFile = null;
    },
  };
}
