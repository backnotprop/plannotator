/**
 * Which hosts the Inbox knows as a Forgejo or Gitea (#4700). Neither has a naming convention, so a host is never
 * guessed from its name; it is learned, and only these ways:
 *
 * 1. A host the person holds a Forgejo token for (`forgejoTokens` in config.json, or `PLANNOTATOR_FORGEJO_TOKEN` with
 *    `PLANNOTATOR_FORGEJO_URL`: the review app's own token, `forgejoTokenHosts`). Read again at most every
 *    TOKEN_HOSTS_MS, so a token added later counts without a restart.
 * 2. A project's own remote host that no rule names (`unnamedForgeHost`), confirmed once by `GET
 *    https://<host>/api/v1/version`, which every Forgejo and Gitea answers with `{ "version": "…" }` without signing
 *    in. Nothing else is sent: no token, no repository name, no redirect followed. Only a host the project's own
 *    `origin` already points at is ever asked (inbox-project-host.ts), whenever the project's host is looked up for a
 *    ref: a short `owner/repo#123`, a `/pulls/N` link or a gitlab.com MR being added, or an agent's message naming a
 *    `!45`. A yes is kept for the life of the process; a no, or no answer, for PROBE_RETRY_MS. The remote's host has
 *    no port here (`parseRemoteHost` drops it), so the probe asks port 443; a Forgejo on another port is learned from
 *    its token, whose origin keeps the port.
 *
 * What is learned goes to `learnForgejoHosts` (packages/core/forge-refs.ts), so `classifyForgeHost` names the host
 * `forgejo` and a short `owner/repo#123` in that project is on it. A learned host with no token is still never read:
 * its pull requests' state and cards ask only a host with a token (`forgejoRefReader`, packages/server/ref-cards.ts).
 */
import { learnForgejoHosts } from "@plannotator/core/forge-refs";
import { forgejoTokenHosts, loadConfig } from "@plannotator/shared/config";

/**
 * The Inbox's own: token hosts from config.json and the environment, and the probe on the network unless `probe` is
 * false (a test Inbox: no host is ever asked, so a project on an unknown host only learns from a token).
 */
export function createInboxForgejoHosts({ probe }: { probe: boolean }): ForgejoHosts {
  return createForgejoHosts({
    readTokenHosts: () => forgejoTokenHosts(loadConfig()),
    ...(probe ? {} : { fetch: (() => Promise.reject(new Error("no probe in a test Inbox"))) as unknown as typeof fetch }),
  });
}

export const FORGEJO_TOKEN_HOSTS_MS = 30_000;
export const FORGEJO_PROBE_RETRY_MS = 10 * 60_000;
export const FORGEJO_PROBE_TIMEOUT_MS = 3_000;

export interface ForgejoHosts {
  /** The hosts (`host`, `host:port`) a token is configured for, read again at most every FORGEJO_TOKEN_HOSTS_MS. */
  tokenHosts(): ReadonlySet<string>;
  /** Whether `host` (a project's own remote host, normalized) is a Forgejo or Gitea: a token host, or its probe said so. */
  learn(host: string): Promise<boolean>;
}

export function createForgejoHosts(options: {
  /** The token hosts as configured now (default: config.json and the environment, `forgejoTokenHosts`). */
  readTokenHosts: () => ReadonlySet<string>;
  /** Tests pass a fake; the default is the runtime's. */
  fetch?: typeof fetch;
  now?: () => number;
}): ForgejoHosts {
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let tokens: { at: number; hosts: ReadonlySet<string> } | null = null;
  const probed = new Map<string, { yes: boolean; at: number } | Promise<boolean>>();

  const tokenHosts = (): ReadonlySet<string> => {
    if (tokens && now() - tokens.at < FORGEJO_TOKEN_HOSTS_MS) return tokens.hosts;
    let hosts: ReadonlySet<string>;
    try {
      hosts = new Set([...options.readTokenHosts()].map((host) => host.toLowerCase()));
    } catch {
      hosts = new Set();
    }
    tokens = { at: now(), hosts };
    publish();
    return hosts;
  };

  const publish = () => {
    const yes = [...probed].flatMap(([host, entry]) => (!(entry instanceof Promise) && entry.yes ? [host] : []));
    learnForgejoHosts([...(tokens?.hosts ?? []), ...yes]);
  };

  const probe = async (host: string): Promise<boolean> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FORGEJO_PROBE_TIMEOUT_MS);
    try {
      const res = await fetchImpl(`https://${host}/api/v1/version`, { headers: { Accept: "application/json" }, redirect: "manual", signal: controller.signal });
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        return false;
      }
      // The timeout's signal stops a long body too.
      const version = (JSON.parse(await res.text()) as { version?: unknown } | null)?.version;
      return typeof version === "string" && /^\d/.test(version.trim());
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    tokenHosts,
    async learn(raw) {
      const host = raw.toLowerCase();
      const withToken = tokenHosts();
      if (withToken.has(host) || [...withToken].some((one) => one.startsWith(`${host}:`))) return true;
      const hit = probed.get(host);
      if (hit instanceof Promise) return hit;
      if (hit && (hit.yes || now() - hit.at < FORGEJO_PROBE_RETRY_MS)) return hit.yes;
      const asking = probe(host).then((yes) => {
        probed.set(host, { yes, at: now() });
        publish();
        return yes;
      });
      probed.set(host, asking);
      return asking;
    },
  };
}
