/**
 * A stand-in for the Plannotator sign-in service's computer calls (handbook, "Plannotator sign-in service", section
 * "Computer sign-in: the calls"), on loopback, for tests and for pictures. Nothing here reaches a real sign-in
 * address. It checks what the real one checks: the `redirect_uri` form, `client_name`, PKCE S256 against the
 * verifier, a code used once, the device code's polling answers, and `Authorization: Bearer pct_…` on `/v1/*`.
 *
 * The browser is played by `browse(url)`: it follows `/cli/login` to the listener the way a browser follows the
 * redirect after Allow (or Cancel, with `mode.browser = "cancel"`).
 */
import { createHash, randomBytes } from "node:crypto";

export interface StandInCall {
  method: string;
  path: string;
  auth: string | null;
  form: Record<string, string>;
}

export interface StandInAccount {
  id: string;
  name: string;
  email: string;
}

export function standInSignIn(options: { account?: StandInAccount; computerName?: string; port?: number } = {}) {
  const account = options.account ?? { id: "usr_charlie", name: "Charlie Dunn", email: "charlie@acme.example" };
  const calls: StandInCall[] = [];
  /** Codes from /cli/login, each once. */
  const codes = new Map<string, { challenge: string; redirect: string }>();
  /** Keys handed out, and the computer each signs in. */
  const keys = new Map<string, { id: string; name: string }>();
  const mode = {
    browser: "allow" as "allow" | "cancel",
    /** Answers /cli/device/token gives in turn (an error code, "approve", or a status like 503); the last repeats. */
    device: ["authorization_pending", "approve"] as string[],
    /** /cli/device/code answers 429 slow_down. */
    deviceBusy: false,
    /** Every call answers 503. */
    down: false,
    /** Every call but /cli/login answers this redirect (307, 302) to `to` + the same path; null: none. */
    redirect: null as null | { status: number; to: string },
    /** /cli/device/code's `verification_uri_complete` (and `verification_uri`), when set: a link elsewhere. */
    verificationUri: null as string | null,
    /** /cli/device/code's `interval` and `expires_in` (seconds), when set. */
    deviceTiming: null as null | { interval: number; expires_in: number },
    /** /v1/me's name, when set (a name with control characters). */
    name: null as string | null,
    /** /v1/relay-token answers after this long (a slow service). */
    passDelayMs: 0,
    /** Relay passes last this long (seconds). */
    passSeconds: 900,
    /** /v1/relay-token answers 429 rate_limited with Retry-After: 3600 (more than 30 an hour for one computer). */
    passBusy: false,
  };
  let passes = 0;
  let deviceAsked = 0;
  let nowSeconds = () => Math.floor(Date.now() / 1000);

  const mint = (computerName: string) => {
    const key = `pct_${randomBytes(24).toString("base64url")}`;
    keys.set(key, { id: `sin_${randomBytes(6).toString("hex")}`, name: options.computerName ?? computerName.slice(0, 100) });
    return key;
  };
  const jwt = (claims: Record<string, unknown>) => `${Buffer.from(JSON.stringify({ alg: "EdDSA", kid: "k1" })).toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2ln`;
  const bad = (error: string, status = 400) => Response.json({ error }, { status });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    async fetch(req) {
      const url = new URL(req.url);
      const form: Record<string, string> = {};
      if (req.method === "POST") for (const [k, v] of new URLSearchParams(await req.text())) form[k] = v;
      const auth = req.headers.get("authorization");
      calls.push({ method: req.method, path: url.pathname, auth, form });
      if (mode.down) return bad("unavailable", 503);
      if (mode.redirect && url.pathname !== "/cli/login") return new Response(null, { status: mode.redirect.status, headers: { Location: `${mode.redirect.to}${url.pathname}` } });
      const p = url.searchParams;
      if (req.method === "GET" && url.pathname === "/cli/login") {
        const redirect = p.get("redirect_uri") ?? "";
        if (!/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirect) || p.get("client_name") !== "Plannotator" || p.get("code_challenge_method") !== "S256") return bad("invalid_request");
        if (!/^[A-Za-z0-9_-]{43}$/.test(p.get("code_challenge") ?? "") || !p.get("state")) return bad("invalid_request");
        const back = new URL(redirect);
        back.searchParams.set("state", p.get("state")!);
        if (mode.browser === "cancel") back.searchParams.set("error", "access_denied");
        else {
          const code = `plc_${randomBytes(16).toString("base64url")}`;
          codes.set(code, { challenge: p.get("code_challenge")!, redirect });
          back.searchParams.set("code", code);
        }
        return Response.redirect(back.toString(), 302);
      }
      if (req.method === "POST" && url.pathname === "/cli/token") {
        const issued = codes.get(form.code ?? "");
        codes.delete(form.code ?? "");
        const challenge = createHash("sha256").update(form.code_verifier ?? "").digest("base64url");
        if (form.grant_type !== "authorization_code" || !issued || issued.redirect !== form.redirect_uri || issued.challenge !== challenge) return bad("invalid_grant");
        return Response.json({ access_token: mint(form.computer_name ?? ""), token_type: "Bearer" });
      }
      if (req.method === "POST" && url.pathname === "/cli/device/code") {
        if (mode.deviceBusy) return bad("slow_down", 429);
        deviceAsked = 0;
        const origin = `http://127.0.0.1:${server.port}`;
        return Response.json({
          device_code: "dvc_standin",
          user_code: "WDJB-MJHT",
          verification_uri: mode.verificationUri ?? `${origin}/device`,
          verification_uri_complete: mode.verificationUri ?? `${origin}/device?user_code=WDJB-MJHT`,
          expires_in: mode.deviceTiming?.expires_in ?? 600,
          interval: mode.deviceTiming?.interval ?? 5,
        });
      }
      if (req.method === "POST" && url.pathname === "/cli/device/token") {
        if (form.device_code !== "dvc_standin") return bad("invalid_grant");
        const next = mode.device[Math.min(deviceAsked++, mode.device.length - 1)]!;
        if (next === "approve") return Response.json({ access_token: mint(form.computer_name ?? ""), token_type: "Bearer" });
        if (/^\d+$/.test(next)) return bad("unavailable", Number(next));
        return bad(next);
      }
      const key = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
      const computer = keys.get(key);
      if (url.pathname.startsWith("/v1/") && !computer) return bad("unauthorized", 401);
      if (req.method === "GET" && url.pathname === "/v1/me") return Response.json({ ...account, ...(mode.name === null ? {} : { name: mode.name }), computer: computer! });
      if (req.method === "POST" && url.pathname === "/v1/relay-token") {
        if (mode.passDelayMs) await Bun.sleep(mode.passDelayMs);
        if (mode.passBusy) return Response.json({ error: { code: "rate_limited", message: "Too many requests." } }, { status: 429, headers: { "Retry-After": "3600" } });
        passes += 1;
        const iat = nowSeconds();
        const exp = iat + mode.passSeconds;
        // As the account service answers it (its agents.md § 2d): the pass and when it ends.
        return Response.json({ token: jwt({ iss: `http://127.0.0.1:${server.port}`, aud: "plannotator-relay", sub: account.id, sid: computer!.id, jti: `j${passes}`, iat, exp }), expires_at: new Date(exp * 1000).toISOString() });
      }
      if (req.method === "POST" && url.pathname === "/v1/sign-out") {
        keys.delete(key);
        return new Response(null, { status: 204 });
      }
      return new Response("Not found", { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    origin,
    calls,
    mode,
    keys,
    /** Relay passes issued so far. */
    passes: () => passes,
    /** Remove a computer from elsewhere (Spaces on the web): its key answers 401 from now on. */
    remove: (key: string) => keys.delete(key),
    /** The clock passes are stamped with (seconds). */
    setNow: (fn: () => number) => {
      nowSeconds = fn;
    },
    /** The person's browser: opens the sign-in page and follows its redirect back to the listener. */
    browse: async (url: string): Promise<boolean> => {
      await fetch(url, { redirect: "follow" }).catch(() => null);
      return true;
    },
    stop: () => server.stop(true),
  };
}
