/** Test helper: a request whose body arrives in two chunks, split inside a multi-byte UTF-8 character. */
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";

export const SPLIT_BODY_TEXT = '{"comment":"日本語 🎉"}';

/** Splits one byte into the first "日" (three bytes in UTF-8). */
export function splitRequest(text: string): IncomingMessage {
	const bytes = Buffer.from(text, "utf-8");
	const cut = Buffer.byteLength(text.slice(0, text.indexOf("日")), "utf-8") + 1;
	return Readable.from([bytes.subarray(0, cut), bytes.subarray(cut)], { objectMode: true }) as unknown as IncomingMessage;
}
