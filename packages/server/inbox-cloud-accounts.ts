/**
 * Settings → Cloud agents → "Start agents in the cloud": the person's own boat and Conductor keys (Cloud agents plan,
 * step 2: read only). A pasted key is kept only once its service's `GET /me` accepts it, in the Inbox's secret vault
 * (the macOS Keychain, the Secret Service, DPAPI, or a 0600 file); beside it, in `<dataDir>/inbox/cloud-accounts.json`,
 * only its last 4, the store and the account's name, so reading Settings never opens the Keychain. Linked boat also
 * reads the machines the Inbox made (label INBOX_BOAT_LABEL): how many are up, how many are stopped, and today's cost.
 * Nothing here makes, stops or changes anything on either account.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INBOX_BOAT_LABEL, INBOX_CLOUD_PROVIDERS, type InboxCloudAccount, type InboxCloudAccounts, type InboxCloudLinked, type InboxCloudProvider } from "@plannotator/core/inbox-cloud-accounts";
import { checkServerSession, INBOX_SERVER_SESSION_MISMATCH_ERROR, serverSessionMismatchBody } from "@plannotator/core/server-session";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxSecretVault } from "./inbox-secret-vault";

export const CLOUD_ACCOUNTS_FILE = join("inbox", "cloud-accounts.json");
const vaultAccount = (provider: InboxCloudProvider) => `cloud:${provider}:api_key`;
const KEY_RE = /^[\x21-\x7e]{8,512}$/;
const ROUTE = /^\/api\/inbox\/cloud-accounts(?:\/(boat|conductor|linked))?$/;

/** Conductor's proxy refuses some default client signatures, so every request names its client. */
const HEADERS = (key: string) => ({ authorization: `Bearer ${key}`, accept: "application/json", "user-agent": "plannotator-inbox" });
const ME: Record<InboxCloudProvider, string> = { boat: "https://boat.dev/api/v1/me", conductor: "https://api.conductor.build/me" };
const BOAT = "https://boat.dev/api/v1";

type Meta = Partial<Record<InboxCloudProvider, { last4: string; store: string; account: string | null }>>;

/** A service's answer that is not a yes: its words, else the status. */
class CloudRefused extends Error {}

export interface CloudAccounts {
  view(): Promise<InboxCloudAccounts>;
  /** What is linked, by name, from this computer's file alone (no request is made): the coordinator's page. */
  linked(): InboxCloudLinked;
  /**
   * Each linked account's room now, one line each, for the coordinator to spread work by (`coordinator usage`):
   * boat's running machines against its plan's cap and what its next start costs, read from boat; Conductor's, linked.
   */
  room(): Promise<string[]>;
  route(req: Request, path: string, via: string): Promise<Response | null>;
  /** The linked account's key, for a move (inbox-cloud-move.ts); null when it is not linked. Never sent anywhere else. */
  keyOf(provider: InboxCloudProvider): Promise<string | null>;
  isLinked(provider: InboxCloudProvider): boolean;
  /** How the Inbox reaches boat and Conductor (a test's stand-in in the sandbox). */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
}

export function createCloudAccounts(options: {
  /** The `cloud-agents` switch. Off: nothing is linked, and no request leaves, whoever asks. Absent: on. */
  on?: () => boolean;
  dataDir: string;
  vault: InboxSecretVault;
  serverSession: string;
  json: (body: unknown, status?: number) => Response;
  readBody: (req: Request) => Promise<Record<string, unknown>>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => Date;
  /** A key was linked: what waited for one can go on. */
  onLinked?: (provider: InboxCloudProvider) => void;
  /** The person unlinked it: its key is used for nothing from now on. */
  onUnlinked?: (provider: InboxCloudProvider) => void;
}): CloudAccounts {
  const { json, vault } = options;
  const on = () => options.on?.() !== false;
  const reach = options.fetch ?? fetch;
  // The one way to boat and Conductor, for this file and for every other that takes its `fetch`.
  const request = async (url: string, init: RequestInit): Promise<Response> => {
    if (!on()) throw new Error("Agents in the cloud are off (the cloud-agents switch).");
    return reach(url, init);
  };
  const metaPath = join(options.dataDir, CLOUD_ACCOUNTS_FILE);

  const readMeta = (): Meta => {
    if (!on() || !existsSync(metaPath)) return {};
    try {
      return JSON.parse(readFileSync(metaPath, "utf8")) as Meta;
    } catch {
      return {};
    }
  };
  const writeMeta = (meta: Meta) => {
    mkdirSync(join(options.dataDir, "inbox"), { recursive: true, mode: 0o700 });
    const temp = `${metaPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(meta)}\n`, { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, metaPath);
  };

  const get = async (url: string, key: string): Promise<Record<string, unknown>> => {
    const res = await request(url, { headers: HEADERS(key), signal: AbortSignal.timeout(15_000) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return body;
    const words = (body.userMessage ?? body.message ?? (body.error as { message?: unknown } | undefined)?.message) as unknown;
    throw new CloudRefused(res.status === 401 ? "It did not accept this key." : typeof words === "string" && words ? words : `It answered with an error (${res.status}). Try again later.`);
  };

  const accountName = (provider: InboxCloudProvider, me: Record<string, unknown>): string | null => {
    const user = (provider === "boat" ? me.user : me) as Record<string, unknown> | undefined;
    const name = provider === "boat" ? (user?.login ?? user?.displayName) : (user?.name ?? user?.organizationName);
    return typeof name === "string" && name.trim() ? name.trim() : null;
  };

  /** The Inbox's own boat machines: up or stopped, and their cost since midnight UTC. */
  const boatNow = async (key: string): Promise<InboxCloudAccount["now"]> => {
    const label = encodeURIComponent(`${INBOX_BOAT_LABEL.key}=${INBOX_BOAT_LABEL.value}`);
    const machines: { id: string; state: string; stoppedAt?: string | null }[] = [];
    for (let cursor: string | null = null; ; ) {
      const page = await get(`${BOAT}/sandboxes?limit=200&label=${label}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, key);
      machines.push(...((page.sandboxes as typeof machines | undefined) ?? []));
      const info = page.pageInfo as { nextCursor?: string | null; hasMore?: boolean } | undefined;
      if (!info?.hasMore || !info.nextCursor) break;
      cursor = info.nextCursor;
    }
    const now = options.now?.() ?? new Date();
    const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const asleep = (state: string) => state === "archived" || state === "archiving" || state === "cancelled" || state === "error";
    // Today's cost of all of them in one request, whatever their number (boat sums it per value of the label).
    const usage = await get(`${BOAT}/usage?groupBy=${encodeURIComponent(`label:${INBOX_BOAT_LABEL.key}`)}&since=${encodeURIComponent(midnight.toISOString())}`, key);
    // `value` is null for machines without the label. Past 1,000 values boat says `hasMore` and offers no next page:
    // ours missing then is unknown, not $0.
    const ours = (usage.groups as { value: string | null; dollars?: unknown }[] | undefined)?.find((g) => g.value === INBOX_BOAT_LABEL.value);
    const dollars = typeof ours?.dollars === "number" ? ours.dollars : usage.hasMore === true ? null : 0;
    const working = machines.filter((m) => !asleep(m.state)).length;
    return { working, asleep: machines.length - working, dollars_today: dollars === null ? null : Math.round(dollars * 100) / 100 };
  };

  const view = async (): Promise<InboxCloudAccounts> => {
    const meta = readMeta();
    const accounts = await Promise.all(
      INBOX_CLOUD_PROVIDERS.map(async (provider): Promise<InboxCloudAccount> => {
        const kept = meta[provider];
        if (!kept) return { provider, linked: false, account: null, last4: null, store: null, now: null, problem: null };
        let now: InboxCloudAccount["now"] = null;
        let problem: string | null = null;
        if (provider === "boat") {
          try {
            const key = await vault.get(vaultAccount(provider));
            if (key) now = await boatNow(key);
            else problem = "The key is no longer in the Keychain. Link boat again.";
          } catch (error) {
            problem = error instanceof CloudRefused ? `boat: ${error.message}` : "boat could not be reached.";
          }
        }
        return { provider, linked: true, account: kept.account, last4: kept.last4, store: kept.store, now, problem };
      }),
    );
    return { accounts };
  };

  const link = async (provider: InboxCloudProvider, raw: unknown) => {
    const key = typeof raw === "string" ? raw.trim() : "";
    if (!KEY_RE.test(key)) throw new InboxError("validation_error", "key: that doesn't look like an API key.", { field: "key" });
    let me: Record<string, unknown>;
    try {
      me = await get(ME[provider], key);
    } catch (error) {
      const words = error instanceof CloudRefused ? error.message : "It could not be reached. Try again.";
      throw new InboxError("validation_error", `key: ${provider === "boat" ? "boat" : "Conductor"}: ${words}`, { field: "key" });
    }
    await vault.set(vaultAccount(provider), key);
    writeMeta({ ...readMeta(), [provider]: { last4: key.slice(-4), store: vault.kind, account: accountName(provider, me) } });
  };

  const unlink = async (provider: InboxCloudProvider) => {
    const { [provider]: _gone, ...rest } = readMeta();
    writeMeta(rest);
    options.onUnlinked?.(provider);
    await vault.remove(vaultAccount(provider));
  };

  const linked = (): InboxCloudLinked => {
    const meta = readMeta();
    return { linked: INBOX_CLOUD_PROVIDERS.flatMap((provider) => (meta[provider] ? [{ provider, account: meta[provider]!.account }] : [])) };
  };

  /**
   * boat runs agents the Inbox starts (`coordinator start --in boat`), only when its person said when and how: the owner,
   * 2026-12-17, "it's up to users to decide and dictate when and how coordinators should ever use boat or any cloud agent".
   */
  const ONLY_WHEN_ASKED = "start agents there only when the person has said when and how";
  const BOAT_ON = `${ONLY_WHEN_ASKED}: coordinator start --in boat`;
  const room = async (): Promise<string[]> =>
    Promise.all(
      linked().linked.map(async ({ provider, account }) => {
        const name = `${provider === "boat" ? "boat" : "Conductor"}${account ? ` (${account})` : ""}`;
        if (provider === "conductor") return `${name}: linked; ${ONLY_WHEN_ASKED}: coordinator start --agent conductor.`;
        try {
          const key = await vault.get(vaultAccount("boat"));
          if (!key) return `${name}: the key is no longer kept here; link boat again.`;
          const limits = await get(`${BOAT}/limits`, key);
          const up = typeof limits.activeSandboxes === "number" ? limits.activeSandboxes : null;
          const cap = typeof limits.maxActiveSandboxes === "number" ? limits.maxActiveSandboxes : null;
          const starts = limits.starts as { unlimited?: unknown; day?: { remaining?: unknown } } | undefined;
          const left = starts?.unlimited === true ? null : starts?.day?.remaining;
          const running = up !== null ? `${up}${cap !== null ? ` of ${cap}` : ""} machines running` : null;
          // What the next start costs: 0 while the plan's starts last, then a price from the wallet; null once boat refuses it.
          const next = limits.nextStartDollars;
          if (limits.canStart === false || next === null) return `${name}: ${running ? `${running}, ` : ""}boat starts no more machines for now; start agents elsewhere until it does.`;
          const paid = typeof next === "number" && next > 0 ? `each further one costs ${next < 0.01 ? "less than $0.01" : `$${next.toFixed(2)}`}` : left === 0 ? "further ones are paid" : null;
          const parts = [running, paid ? `the included starts are used up and ${paid}` : typeof left === "number" ? `${left} included starts left today` : null].filter(Boolean);
          return `${name}: ${parts.length ? parts.join(", ") : "linked"}; ${BOAT_ON}.`;
        } catch (error) {
          return `${name}: ${error instanceof CloudRefused ? error.message : "could not be reached"}`;
        }
      }),
    );

  return {
    view,
    linked,
    room,
    fetch: request,
    isLinked: (provider) => !!readMeta()[provider],
    keyOf: async (provider) => (readMeta()[provider] ? await vault.get(vaultAccount(provider)) : null),
    async route(req, path, via) {
      const match = ROUTE.exec(path);
      if (!match) return null;
      // The coordinator's page: what is linked, from this computer's file alone, no request to either service.
      if (match[1] === "linked") return req.method === "GET" ? json(linked()) : json({ error: "Use GET." }, 405);
      const provider = match[1] as InboxCloudProvider | undefined;
      if (!provider) return req.method === "GET" ? json(await view()) : json({ error: "Use GET." }, 405);
      if (req.method !== "POST") return json({ error: "Use POST." }, 405);
      if (via !== "local" && req.headers.get("x-forwarded-proto") !== "https") {
        return json({ error: "An API key is accepted only over HTTPS.", code: "https_required" }, 403);
      }
      const body = await options.readBody(req);
      if (checkServerSession(body, options.serverSession) === "mismatch") return json(serverSessionMismatchBody(INBOX_SERVER_SESSION_MISMATCH_ERROR), 409);
      if (body.key === null) await unlink(provider);
      else {
        await link(provider, body.key);
        options.onLinked?.(provider);
      }
      return json(await view());
    },
  };
}
