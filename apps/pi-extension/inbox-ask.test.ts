/**
 * Letting go of the Inbox's ask bridge (inbox-ask.ts): when the wake lets go (disposed, or another process holds the
 * session), an answer still running here finishes first; only then does the client stop and say `gone`, so the next
 * question makes a new bridge and goes to the process that polls. A stand-in for the bridge's two paths on
 * 127.0.0.1 port 0 records what the client posts.
 */
import { afterEach, expect, test } from "bun:test";
import type { SessionBridge } from "./generated/ai/session-bridge.ts";
import { runPiInboxAsk } from "./inbox-ask.ts";

const stops: (() => void)[] = [];
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
});

test("letting go waits for the running answer, then says gone once", async () => {
	const events: { type?: string; status?: string }[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const path = new URL(req.url).pathname;
			if (path.endsWith("/event")) {
				const body = (await req.json()) as { type?: string; status?: string; events?: { type?: string; status?: string }[] };
				events.push(...(body.events ?? [body]));
				return Response.json({ ok: true });
			}
			await Bun.sleep(30);
			return Response.json({ commands: [] });
		},
	});
	stops.push(() => server.stop(true));
	const bridge: SessionBridge = { host: "pi", modes: { turn: true, transient: false }, status: () => "ready", ask: () => {} };
	let answering = true;
	const letGo = new AbortController();
	let ended = false;
	const run = runPiInboxAsk(bridge, () => answering, { baseUrl: `http://127.0.0.1:${server.port}/api/inbox/ask/pi-s`, token: "t", signal: letGo.signal }, { pollWaitMs: 50 }).then(() => {
		ended = true;
	});

	letGo.abort();
	await Bun.sleep(1_500);
	expect(ended).toBe(false);
	expect(events.filter((event) => event.status === "gone")).toEqual([]);

	answering = false;
	await run;
	expect(events.filter((event) => event.type === "status" && event.status === "gone")).toHaveLength(1);
}, 15_000);
