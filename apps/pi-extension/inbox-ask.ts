/**
 * The Inbox's side questions (Ask AI on a thread this session owns) for Pi and Oh My Pi: the session's "Ask this
 * session" bridge (pi-session-bridge.ts) on the Inbox's ask bridge for the session, so a question runs as Pi's own
 * turn and its answer streams to the Inbox. The bridge never steers a question into a running turn: while a run goes
 * it says `busy`, and the Inbox shows the question waiting for the turn.
 *
 * Letting go (the wake disposed, or another process holds the session now) waits for an answer still running here,
 * then says `gone` on the bridge, as the Claude Code mod's `leave` and OpenCode's `runAsk` do, so the next question
 * makes a new bridge and goes to the process that polls.
 */

import type { SessionBridge } from "./generated/ai/session-bridge.ts";
import { SESSION_BRIDGE_EVENT_PATH } from "./generated/ai/session-bridge-pull.ts";
import { runPullSessionBridgeClient } from "./generated/ai/session-bridge-pull-client.ts";
import { directFetchInit } from "./generated/loopback-proxy.ts";

/** While an answer still runs in a process that let go of the session, how often it looks whether it ended. */
export const PI_ASK_RELEASE_CHECK_MS = 1_000;

/** The Inbox is on this machine: never through a proxy. */
const loopbackFetch = ((input: string | URL | Request, init?: RequestInit) => fetch(input, directFetchInit(init ?? {}))) as typeof fetch;

export async function runPiInboxAsk(
	bridge: SessionBridge,
	isAskActive: () => boolean,
	input: { baseUrl: string; token: string; signal: AbortSignal },
	options: { pollWaitMs?: number } = {},
): Promise<void> {
	const stop = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const letGo = () => {
		if (stop.signal.aborted) return;
		if (!isAskActive()) stop.abort();
		else timer = setTimeout(letGo, PI_ASK_RELEASE_CHECK_MS);
	};
	if (input.signal.aborted) letGo();
	else input.signal.addEventListener("abort", letGo, { once: true });
	try {
		await runPullSessionBridgeClient({
			baseUrl: input.baseUrl,
			token: input.token,
			bridge,
			signal: stop.signal,
			fetch: loopbackFetch,
			...(options.pollWaitMs ? { pollWaitMs: options.pollWaitMs } : {}),
		});
	} catch {
		// The client stopped: the next question that waits starts another.
	} finally {
		clearTimeout(timer);
		input.signal.removeEventListener("abort", letGo);
		// Only when this side let go: after the Inbox closed the bridge, a new one at the same address may be another client's.
		if (stop.signal.aborted) {
			await loopbackFetch(`${input.baseUrl}${SESSION_BRIDGE_EVENT_PATH}`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${input.token}` },
				body: JSON.stringify({ type: "status", status: "gone" }),
				signal: AbortSignal.timeout(3_000),
			}).catch(() => undefined);
		}
	}
}
