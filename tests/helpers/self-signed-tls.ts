/**
 * A private certificate authority and a server certificate for 127.0.0.1,
 * made with `openssl` in a temp dir: the stand-in for a network that inspects
 * HTTPS with its own root, which Bun's built-in roots do not hold. Works with
 * OpenSSL and with macOS's LibreSSL.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SelfSignedTls {
  /** The root's certificate (PEM), and its file: what NODE_EXTRA_CA_CERTS points at. */
  caPem: string;
  caFile: string;
  /** The server's certificate and key, for Bun.serve({ tls }). */
  cert: string;
  key: string;
}

function openssl(dir: string, args: string[]): void {
  const r = spawnSync("openssl", args, { cwd: dir, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`openssl ${args[0]} failed: ${r.stderr || r.error?.message}`);
}

export function makeSelfSignedTls(dir: string): SelfSignedTls {
  writeFileSync(join(dir, "ca.cnf"), "[req]\ndistinguished_name=dn\n[dn]\n[v3_ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n");
  writeFileSync(join(dir, "leaf.cnf"), "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n");
  openssl(dir, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Plannotator Test Inspecting Root", "-config", "ca.cnf", "-extensions", "v3_ca"]);
  openssl(dir, ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", "/CN=127.0.0.1", "-config", "ca.cnf"]);
  openssl(dir, ["x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "leaf.pem", "-days", "2", "-extfile", "leaf.cnf"]);
  writeFileSync(join(dir, "index.txt"), "");
  writeFileSync(join(dir, "serial"), "1000\n");
  return {
    caPem: readFileSync(join(dir, "ca.pem"), "utf-8"),
    caFile: join(dir, "ca.pem"),
    cert: readFileSync(join(dir, "leaf.pem"), "utf-8"),
    key: readFileSync(join(dir, "leaf.key"), "utf-8"),
  };
}

/**
 * Another server certificate from the same private root (call
 * makeSelfSignedTls on `dir` first): `san` as given (`DNS:other.example`, a
 * wrong name for 127.0.0.1) and, optionally, validity dates in the past
 * (`YYYYMMDDHHMMSSZ`) for an expired one. `openssl ca` takes explicit dates in
 * OpenSSL 1.1 to 4 and LibreSSL alike, where `x509 -days` refuses a past end.
 */
export function signLeaf(
  dir: string,
  name: string,
  opts: { san: string; startDate?: string; endDate?: string },
): { cert: string; key: string } {
  writeFileSync(join(dir, `${name}.ext`), `basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${opts.san}\n`);
  writeFileSync(join(dir, "signer.cnf"), "[ca]\ndefault_ca=c\n[c]\ndatabase=index.txt\nnew_certs_dir=.\nserial=serial\ndefault_md=sha256\ndefault_days=2\npolicy=p\nunique_subject=no\n[p]\ncommonName=supplied\n");
  openssl(dir, ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", "/CN=127.0.0.1", "-config", "ca.cnf"]);
  openssl(dir, [
    "ca", "-batch", "-notext", "-config", "signer.cnf", "-cert", "ca.pem", "-keyfile", "ca.key",
    "-in", `${name}.csr`, "-out", `${name}.pem`, "-extfile", `${name}.ext`,
    ...(opts.startDate ? ["-startdate", opts.startDate] : []),
    ...(opts.endDate ? ["-enddate", opts.endDate] : []),
  ]);
  return {
    cert: readFileSync(join(dir, `${name}.pem`), "utf-8"),
    key: readFileSync(join(dir, `${name}.key`), "utf-8"),
  };
}
