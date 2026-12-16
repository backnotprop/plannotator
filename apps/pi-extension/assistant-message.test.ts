/**
 * The last-message lookups (annotate-last) read the active branch on both kinds of Pi host: one that returns the
 * branch at once (upstream Pi, Oh My Pi) and one that returns a promise of it (some Pi forks, #4709).
 *
 * What regresses if this fails: on a host that answers with a promise, annotate-last finds no assistant message
 * (or throws), opens the tool-calling message, or anchors feedback to the wrong message.
 */
import { describe, expect, test } from "bun:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { HISTORY_HOSTS, historyAnswer, type HistoryHost } from "../../tests/helpers/pi-session-history.ts";
import {
	findAssistantMessageByEntryId,
	getLastAssistantMessageSnapshot,
	getLastAssistantMessageText,
	getRecentAssistantMessages,
	hasSessionMovedPastEntry,
	isAssistantEntryForToolCall,
} from "./assistant-message.ts";

type Entry = { id: string; type: string; message?: unknown };

const assistant = (id: string, content: unknown[]): Entry => ({ id, type: "message", message: { role: "assistant", content } });
const user = (id: string, text: string): Entry => ({ id, type: "message", message: { role: "user", content: [{ type: "text", text }] } });

const BRANCH: Entry[] = [
	user("u1", "First question."),
	assistant("a1", [{ type: "text", text: "First answer." }]),
	user("u2", "Second question."),
	assistant("a2", [{ type: "text", text: "Real answer to annotate." }]),
	user("u3", "Open that in Plannotator."),
	assistant("a3", [
		{ type: "text", text: "Opening it in Plannotator now." },
		{ type: "toolCall", id: "call-last", name: "plannotator", arguments: { action: "last" } },
	]),
];

function contextOn(host: HistoryHost, branch: Entry[], idle = true): ExtensionContext {
	return {
		isIdle: () => idle,
		sessionManager: {
			getBranch: () => historyAnswer(host, branch),
			getEntries: () => historyAnswer(host, branch),
		},
	} as unknown as ExtensionContext;
}

const skipCall = (entry: { message?: unknown }) => isAssistantEntryForToolCall(entry, "call-last");

for (const host of HISTORY_HOSTS) {
	describe(`last-message lookups on a host whose history answers ${host === "sync" ? "at once" : "with a promise"}`, () => {
		test("finds the newest assistant message on the branch", async () => {
			const ctx = contextOn(host, BRANCH);
			expect(await getLastAssistantMessageSnapshot(ctx)).toEqual({ entryId: "a3", text: "Opening it in Plannotator now." });
			expect(await getLastAssistantMessageText(ctx)).toBe("Opening it in Plannotator now.");
		});

		test("skips the assistant message that is calling the tool", async () => {
			const ctx = contextOn(host, BRANCH);
			expect(await getLastAssistantMessageSnapshot(ctx, skipCall)).toEqual({ entryId: "a2", text: "Real answer to annotate." });
			const recent = await getRecentAssistantMessages(ctx, 25, skipCall);
			expect(recent.map((message) => message.messageId)).toEqual(["a2", "a1"]);
		});

		test("finds a chosen message by id, and knows the session moved past it", async () => {
			const ctx = contextOn(host, BRANCH);
			expect(await findAssistantMessageByEntryId(ctx, "a1")).toEqual({ entryId: "a1", text: "First answer." });
			expect(await findAssistantMessageByEntryId(ctx, "u1")).toBeNull();
			expect(await hasSessionMovedPastEntry(ctx, "a1")).toBe(true);
			expect(await hasSessionMovedPastEntry(ctx, "a3")).toBe(false);
		});

		test("an empty branch has no last message", async () => {
			const ctx = contextOn(host, []);
			expect(await getLastAssistantMessageSnapshot(ctx)).toBeNull();
			expect(await getRecentAssistantMessages(ctx, 25)).toEqual([]);
		});
	});
}
