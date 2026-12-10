import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export type Json = Record<string, any>;

export const relayDir = resolve(import.meta.dir, "..");
export const wrangler = join(relayDir, "node_modules", ".bin", "wrangler");

export const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
export const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(value)}`);
    await sleep(100);
  }
}

export function freePort(): number {
  return freePorts(1)[0]!;
}

/** `n` ports free now, and distinct: each probe is held until all are picked, so two cannot be handed the same port. */
export function freePorts(n: number): number[] {
  const servers = Array.from({ length: n }, () => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }));
  const ports = servers.map((server) => server.port);
  for (const server of servers) server.stop(true);
  return ports;
}

export async function helloOf(relayUrl: string, mailboxId: string, secret: string): Promise<Json> {
  const socket = new WebSocket(`${relayUrl.replace(/^http/, "ws")}/v1/mailboxes/${mailboxId}/socket`, { headers: { Authorization: `Bearer ${secret}` } } as unknown as string[]);
  try {
    return await new Promise<Json>((done, fail) => {
      socket.onmessage = (event) => done(JSON.parse(String(event.data)));
      socket.onerror = () => fail(new Error("the socket failed"));
      setTimeout(() => fail(new Error("no hello")), 10_000);
    });
  } finally {
    socket.close();
  }
}

export interface Relay {
  url: string;
  persist: string;
  log: () => string;
  stop: () => Promise<void>;
}

/**
 * How long a start may take before it fails. The first start of a run bundles the worker and starts workerd cold, and
 * on a loaded runner that is the slow one; later starts get the usual bound. A passing start returns as soon as the
 * worker answers, so a longer bound costs nothing then.
 */
const FIRST_START_MS = 85_000;
const START_MS = 60_000;
let firstStart = true;
/** workerd's (or Node's) words when the port it was given was taken between `freePorts` and its bind. */
const BIND_FAILED = /EADDRINUSE|address already in use/i;

export async function startRelay(name: string, vars: Record<string, string>, options: { keep?: boolean } = {}): Promise<Relay> {
  const persist = join(relayDir, ".wrangler", `proof-${name}`);
  if (!options.keep) rmSync(persist, { recursive: true, force: true });
  mkdirSync(persist, { recursive: true });
  const envFile = join(persist, "relay.env");
  writeFileSync(envFile, Object.entries(vars).map(([k, v]) => (/^[\w.:/+=-]*$/.test(v) ? `${k}=${v}\n` : `${k}='${v}'\n`)).join(""), { mode: 0o600 });
  const bound = firstStart ? FIRST_START_MS : START_MS;
  firstStart = false;
  const end = Date.now() + bound;
  // A port can be taken by another socket after `freePorts` let it go: that start alone is made again on fresh ports.
  for (let attempt = 1; ; attempt++) {
    const started = await startOnce(name, persist, envFile, end);
    if (started.relay) return started.relay;
    if (attempt >= 2 || !started.bindFailed) throw new Error(started.error);
  }
}

async function startOnce(name: string, persist: string, envFile: string, end: number): Promise<{ relay?: Relay; bindFailed?: boolean; error: string }> {
  const [port, inspectorPort] = freePorts(2) as [number, number];
  let output = "";
  const child = Bun.spawn(
    [wrangler, "dev", "--local", "--upstream-protocol", "https", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", String(inspectorPort), "--persist-to", persist, "--env-file", envFile, "--show-interactive-dev-session=false"],
    { cwd: relayDir, stdout: "pipe", stderr: "pipe", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } },
  );
  for (const stream of [child.stdout, child.stderr]) {
    void (async () => {
      for await (const chunk of stream) output += new TextDecoder().decode(chunk);
    })();
  }
  let exitCode: number | null = null;
  void child.exited.then((code) => void (exitCode = code));
  const url = `http://127.0.0.1:${port}`;
  // Ready: the worker itself answers (a 404 for a path it does not serve), not a line wrangler prints before workerd is up.
  let status = 0;
  for (;;) {
    status = await fetch(`${url}/v1/nothing`, { signal: AbortSignal.timeout(5_000) })
      .then((r) => r.status)
      .catch(() => 0);
    if (status === 404) break;
    // Failures name wrangler's own words, read now (not when the wait began, when it had said nothing yet).
    if (exitCode !== null) return { error: `wrangler dev for ${name} exited (code ${exitCode}) before the worker answered on ${url}:\n${output}` };
    const bindFailed = BIND_FAILED.test(output);
    if (bindFailed || Date.now() > end) {
      child.kill();
      await child.exited;
      writeFileSync(join(persist, "wrangler.log"), output);
      const why = bindFailed ? `could not bind its port (${port} or inspector ${inspectorPort})` : `did not answer on ${url} in time (last status ${status})`;
      return { bindFailed, error: `wrangler dev for ${name} ${why}:\n${output}` };
    }
    await sleep(100);
  }
  return {
    error: "",
    relay: {
      url,
      persist,
      log: () => output,
      stop: async () => {
        child.kill();
        rmSync(envFile, { force: true });
        writeFileSync(join(persist, "wrangler.log"), output);
        await child.exited;
      },
    },
  };
}

export function mailboxFiles(relay: Relay): string[] {
  const dir = join(relay.persist, "v3", "do", "plannotator-relay-Mailbox");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite").map((f) => join(dir, f)) : [];
}

export function readMailbox(relay: Relay, mailboxId: string): { mailbox: Json | null; devices: Json[] } {
  for (const file of mailboxFiles(relay)) {
    const db = new Database(file, { readonly: true });
    try {
      const name = db.query("SELECT name FROM __miniflare_do_name").get() as { name: string } | null;
      if (name?.name !== mailboxId) continue;
      const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
      if (!tables.includes("mailbox")) return { mailbox: null, devices: [] };
      return { mailbox: db.query("SELECT * FROM mailbox").get() as Json, devices: db.query("SELECT * FROM devices ORDER BY id").all() as Json[] };
    } finally {
      db.close();
    }
  }
  return { mailbox: null, devices: [] };
}

export function dumpMailbox(relay: Relay, mailboxId: string): Json {
  for (const file of mailboxFiles(relay)) {
    const db = new Database(file, { readonly: true });
    try {
      const name = db.query("SELECT name FROM __miniflare_do_name").get() as { name: string } | null;
      if (name?.name !== mailboxId) continue;
      const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").all() as { name: string }[]).map((t) => t.name);
      return Object.fromEntries(tables.map((t) => [t, db.query(`SELECT * FROM ${t}`).all()]));
    } finally {
      db.close();
    }
  }
  return {};
}

export function storageBytes(relay: Relay): Buffer {
  const dir = join(relay.persist, "v3", "do", "plannotator-relay-Mailbox");
  return Buffer.concat(readdirSync(dir).map((f) => readFileSync(join(dir, f))));
}

export function holds(bytes: Buffer, text: string): boolean {
  return bytes.includes(Buffer.from(text, "utf8")) || bytes.includes(Buffer.from(text, "utf16le"));
}
