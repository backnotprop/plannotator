
import { INBOX_CLOUD_WAKE_TIMEOUT_MS, inboxCloudRequest, inboxCloudWakeHeaders, type InboxCloudPreset } from "@plannotator/core/inbox-cloud";

export type CloudPostResult =
  | { kind: "answered"; status: number; retryAfter: string | null; body: unknown }
  | { kind: "timeout" }
  | { kind: "unreachable" };

/** Whether a failed `fetch` never reached the other end, so nothing of it was sent. */
export const neverConnected = (error: unknown): boolean => NEVER_CONNECTED.test(`${(error as { code?: unknown })?.code ?? ""} ${error instanceof Error ? error.message : String(error)}`);
const NEVER_CONNECTED = /ConnectionRefused|ECONNREFUSED|FailedToOpenSocket|ENOTFOUND|EAI_AGAIN|DNS|getaddrinfo|Unable to connect|UnknownHost/i;

export async function postCloudWebhook(
  agent: { preset: InboxCloudPreset; url: string; key: string },
  body: Record<string, unknown>,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<CloudPostResult> {
  const send = options.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? INBOX_CLOUD_WAKE_TIMEOUT_MS);
  try {
    const request = inboxCloudRequest(agent.preset, agent.url, body);
    const response = await send(request.url, {
      method: "POST",
      headers: inboxCloudWakeHeaders(agent.preset, agent.key),
      body: JSON.stringify(request.body),
      redirect: "manual",
      signal: controller.signal,
    });
    let parsed: unknown = null;
    try {
      const text = (await response.text()).slice(0, 64 * 1024);
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { kind: "answered", status: response.status, retryAfter: response.headers.get("retry-after"), body: parsed };
  } catch (error) {
    if (controller.signal.aborted) return { kind: "timeout" };
    return neverConnected(error) ? { kind: "unreachable" } : { kind: "timeout" };
  } finally {
    clearTimeout(timer);
  }
}
