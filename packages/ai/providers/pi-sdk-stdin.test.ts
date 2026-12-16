/**
 * The Bun Ask AI Pi provider writes JSON lines to `pi --mode rpc` on its stdin (a Bun FileSink). A Pi that is gone
 * makes the write fail: by a throw, by write()'s own rejected promise, or by a promise write() and flush() share.
 * What regresses: a rejection nobody holds (Bun ends the review or plan server on one), a failure that never reaches
 * failProcess (the query waits instead of failing), and a late failure of an ended process failing the new one.
 * Fake sinks on a PiProcess, no real Pi.
 */
import { expect, test } from "bun:test";
import { PiProcess } from "./pi-sdk.ts";

/** Runs `body` and answers the promise rejections nobody handled meanwhile. */
async function unhandledRejectionsDuring(body: () => Promise<void> | void): Promise<unknown[]> {
	const unhandled: unknown[] = [];
	const onUnhandled = (reason: unknown) => void unhandled.push(reason);
	process.on("unhandledRejection", onUnhandled);
	try {
		await body();
		await new Promise((resolve) => setTimeout(resolve, 20));
	} finally {
		process.off("unhandledRejection", onUnhandled);
	}
	return unhandled;
}

const epipe = () => Object.assign(new Error("EPIPE: broken pipe, write"), { code: "EPIPE" });

type Sink = { write(chunk: string): unknown; flush(): unknown; end(): unknown };

/** A PiProcess whose process is a fake with this stdin; counts the kills and the process_exited events. */
function withFakeProcess(stdin: Sink) {
	const pi = new PiProcess();
	const state = { kills: 0, exitedEvents: 0 };
	const proc = { stdin, pid: -1, kill: () => void state.kills++ };
	const internals = pi as unknown as { proc: unknown; _alive: boolean };
	internals.proc = proc;
	internals._alive = true;
	pi.onEvent((event) => {
		if (event.type === "process_exited") state.exitedEvents++;
	});
	return { pi, state, internals };
}

test("a write to a Pi that is gone fails the process once and leaves no rejection unhandled", async () => {
	let shared: Promise<number> | undefined;
	const pending = () => (shared ??= Promise.reject(epipe()));
	const shapes: Record<string, Sink> = {
		"write rejects on its own, flush answers a number": { write: () => Promise.reject(epipe()), flush: () => 0, end: () => 0 },
		"write and flush share one rejected promise": { write: pending, flush: pending, end: () => 0 },
		"write throws": {
			write: () => {
				throw epipe();
			},
			flush: () => 0,
			end: () => 0,
		},
	};
	for (const [shape, sink] of Object.entries(shapes)) {
		const { pi, state } = withFakeProcess(sink);
		let message = "";
		const unhandled = await unhandledRejectionsDuring(async () => {
			await pi.sendAndWait({ type: "get_state" }).catch((error: Error) => (message = error.message));
		});
		expect({ shape, unhandled: unhandled.length, failed: message.includes("stdin write failed"), alive: pi.alive, exitedEvents: state.exitedEvents, kills: state.kills }).toEqual({
			shape,
			unhandled: 0,
			failed: true,
			alive: false,
			exitedEvents: 1,
			kills: 1,
		});
	}
});

test("a late write failure of a process already replaced does not fail the new one", async () => {
	let rejectLate!: (error: Error) => void;
	const late = new Promise<number>((_, reject) => (rejectLate = reject));
	const { pi, state, internals } = withFakeProcess({ write: () => 0, flush: () => late, end: () => 0 });
	pi.send({ type: "abort" });
	// The first Pi ended; the session spawned a fresh one, which has a request in flight.
	const fresh = { stdin: { write: () => 0, flush: () => 0, end: () => 0 }, pid: -2, kill: () => void state.kills++ };
	internals.proc = fresh;
	internals._alive = true;
	let settled = "pending";
	void pi.sendAndWait({ type: "get_state" }).then(
		() => (settled = "resolved"),
		() => (settled = "rejected"),
	);
	const unhandled = await unhandledRejectionsDuring(() => {
		rejectLate(epipe());
	});
	expect({ unhandled: unhandled.length, settled, alive: pi.alive, kills: state.kills }).toEqual({ unhandled: 0, settled: "pending", alive: true, kills: 0 });
});
