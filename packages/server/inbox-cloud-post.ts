
import { INBOX_CLOUD_WAKE_TIMEOUT_MS, inboxCloudRequest, inboxCloudWakeHeaders, type InboxCloudPreset } from "@plannotator/core/inbox-cloud";
import { postCopilotComment } from "./inbox-cloud-copilot";

export type CloudPostResult =
  | { kind: "answered"; status: number; retryAfter: string | null; body: unknown }
  | { kind: "timeout" }
  | { kind: "unreachable" };

const NEVER_CONNECTED = /ConnectionRefused|ECONNREFUSED|FailedToOpenSocket|ENOTFOUND|EAI_AGAIN|DNS|getaddrinfo|Unable to connect|UnknownHost/i;

export async function postCloudWebhook(
  agent: { preset: InboxCloudPreset; url: string; key: string | null },
  body: Record<string, unknown>,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<CloudPostResult> {
  if (agent.preset === "copilot") return postCopilotComment(agent.url, typeof body.text === "string" ? body.text : "", { timeoutMs: options.timeoutMs });
  const send = options.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? INBOX_CLOUD_WAKE_TIMEOUT_MS);
  try {
    const request = inboxCloudRequest(agent.preset, agent.url, body);
    const response = await send(request.url, {
      method: "POST",
      headers: inboxCloudWakeHeaders(agent.preset, agent.key ?? ""),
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
    const said = `${(error as { code?: unknown })?.code ?? ""} ${error instanceof Error ? error.message : String(error)}`;
    return NEVER_CONNECTED.test(said) ? { kind: "unreachable" } : { kind: "timeout" };
  } finally {
    clearTimeout(timer);
  }
}
