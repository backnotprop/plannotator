/**
 * A read route's refusal of another site: `Sec-Fetch-Site` says cross-site or
 * same-site (a page on another localhost port is the same site), or an Origin
 * names another page. A request with neither header (a non-browser client)
 * and the window's own page pass. Used by the Inbox's search and skills
 * routes; the attachment and message-image routes refuse the same way.
 */
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";

export const INBOX_CROSS_SITE_BODY = { error: "Cross-origin requests are not accepted.", code: "cross_origin" } as const;
export const INBOX_OPEN_WINDOW_ONLY_BODY = { error: "An agent's window is opened from the Inbox window only.", code: "window_only" } as const;
export const INBOX_WINDOW_ONLY_BODY = { error: "A folder is trusted in the Inbox window.", code: "window_only" } as const;
export const INBOX_FULL_WINDOW_ONLY_BODY = { error: "Full permissions are set in the Inbox window.", code: "window_only" } as const;
/** Remote launch: an agent on another machine is started, stopped or trusted only by a press in the Inbox window. */
export const INBOX_MACHINE_WINDOW_ONLY_BODY = { error: "An agent on another machine is started, stopped or trusted from the Inbox window only.", code: "window_only" } as const;
/**
 * The PR board across machines: a PR on another machine is closed, reopened, merged or given a review thread only for a
 * request that looks like the Inbox window's. Said to a bare call; a local program that imitates the window is not stopped by it.
 */
export const INBOX_MACHINE_PULL_WINDOW_ONLY_BODY = { error: "A pull request on another machine is closed, reopened, merged or given a review thread from the Inbox window only.", code: "window_only" } as const;

/** A banked limit reset is the person's own press: no agent and no bare call uses one. */
export const INBOX_RESET_WINDOW_ONLY_BODY = { error: "A limit reset is used from the Inbox window only, by the person.", code: "window_only" } as const;

export function isCrossSiteRequest(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (site === "cross-site" || site === "same-site") return true;
  return !isSameOriginOrNoOrigin(req.headers.get("origin"), req.headers.get("host") ?? "", site ?? null);
}

/**
 * A write only a person's window may make (answering a permission prompt, trusting a folder): the page's own Origin
 * and this run's `serverSession`. The Origin is the page's own when its host is the Host, or when the browser marked
 * the request `Sec-Fetch-Site: same-origin`: the same-origin guard's rule for a page served through a proxy
 * (request-origin.ts), which is how the VS Code panel reaches the Inbox from a remote window (Remote-SSH, WSL,
 * Codespaces) or through an extension before 2026-10-05. A browser window always sends both; an agent's bare `curl`,
 * an MCP client and the device door send neither. A tightening, not a secret: see "Accepted, not defended" in
 * docs/agent-guides/inbox-launch.md.
 */
export function isWindowRequest(req: Request, body: Record<string, unknown>, serverSession: string): boolean {
  const from = req.headers.get("origin");
  let fromHost: string | null = null;
  try {
    fromHost = from ? new URL(from).host : null;
  } catch {
    fromHost = null;
  }
  if (!fromHost || body.serverSession !== serverSession) return false;
  return fromHost === (req.headers.get("host") ?? "") || req.headers.get("sec-fetch-site")?.trim().toLowerCase() === "same-origin";
}
