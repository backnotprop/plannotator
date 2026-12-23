/**
 * Node mirror of packages/server/external-annotations.sheet.test.ts. What regresses if these fail: the
 * Pi runtime drops a valid `sheetAnchor`, stores a malformed one, or lets PATCH clear it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { createExternalAnnotationHandler } from "./external-annotations.ts";
import { requestUrl } from "./helpers.ts";

const ANCHOR = { v: 1, sheet: "Revenue", range: "C7", fingerprint: "1,350,000", headers: { row: "EMEA", col: "Q3" }, formula: "=SUM(C2:C6)" };

describe("pi external annotations: sheetAnchor", () => {
	const handler = createExternalAnnotationHandler("plan");
	let server: Server;
	let base = "";

	beforeAll(async () => {
		server = createServer(async (req, res) => {
			const handled = await handler.handle(req, res, requestUrl(req));
			if (!handled) {
				res.writeHead(404);
				res.end();
			}
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("no port");
		base = `http://127.0.0.1:${address.port}`;
	});

	afterAll(() => {
		server.close();
	});

	const send = async (method: string, query: string, body?: unknown) => {
		const res = await fetch(`${base}/api/external-annotations${query}`, {
			method,
			headers: { "Content-Type": "application/json" },
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
		return { status: res.status, body: (await res.json()) as { ids?: string[]; error?: string; annotations?: Array<Record<string, unknown>> } };
	};
	const stored = async (id: string) => (await send("GET", "")).body.annotations?.find((a) => a.id === id);

	test("POST stores a valid sheetAnchor and refuses a malformed one", async () => {
		const ok = await send("POST", "", { source: "agent", type: "COMMENT", text: "Exclude Acme", originalText: "Revenue!C7 = 1,350,000", sheetAnchor: ANCHOR });
		expect(ok.status).toBe(201);
		expect((await stored(ok.body.ids![0]!))?.sheetAnchor).toEqual(ANCHOR);
		const bad = await send("POST", "", { source: "agent", type: "COMMENT", text: "x", originalText: "y", sheetAnchor: { ...ANCHOR, v: 2 } });
		expect(bad.status).toBe(400);
		expect(bad.body.error).toContain("sheetAnchor");
	});

	test("PATCH cannot clear the anchor", async () => {
		const ok = await send("POST", "", { source: "agent", type: "COMMENT", text: "Exclude Acme", originalText: "Revenue!C7 = 1,350,000", sheetAnchor: ANCHOR });
		const id = ok.body.ids![0]!;
		const nulled = await send("PATCH", `?id=${encodeURIComponent(id)}`, { sheetAnchor: null });
		expect(nulled.status).toBe(400);
		expect(nulled.body.error).toContain("sheetAnchor");
		expect((await stored(id))?.sheetAnchor).toEqual(ANCHOR);
	});
});
