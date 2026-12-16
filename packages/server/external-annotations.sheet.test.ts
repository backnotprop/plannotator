/**
 * An agent's comment on spreadsheet cells through the external annotations API (Bun runtime; the Pi
 * mirror is apps/pi-extension/server/external-annotations.sheet.test.ts). What regresses if these fail:
 * - a valid `sheetAnchor` is dropped on POST, so the comment lands on no cell;
 * - a malformed one is stored (POST or PATCH) instead of answered 400;
 * - `{"sheetAnchor": null}` on PATCH silently un-anchors the comment.
 */
import { describe, expect, test } from "bun:test";
import { createExternalAnnotationHandler } from "./external-annotations";

const URL_BASE = "http://localhost/api/external-annotations";
const ANCHOR = { v: 1, sheet: "Revenue", range: "C7", fingerprint: "1,350,000", headers: { row: "EMEA", col: "Q3" }, formula: "=SUM(C2:C6)" };

function client() {
  const handler = createExternalAnnotationHandler("plan");
  const send = async (method: string, url: string, body?: unknown) => {
    const res = await handler.handle(
      new Request(url, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      new URL(url),
    );
    return { status: res!.status, body: (await res!.json()) as { ids?: string[]; error?: string; annotations?: Array<Record<string, unknown>> } };
  };
  return {
    post: (body: unknown) => send("POST", URL_BASE, body),
    patch: (id: string, body: unknown) => send("PATCH", `${URL_BASE}?id=${encodeURIComponent(id)}`, body),
    stored: async (id: string) => (await send("GET", URL_BASE)).body.annotations?.find((a) => a.id === id),
  };
}

describe("external annotations: sheetAnchor (Bun)", () => {
  test("POST stores a valid sheetAnchor and refuses a malformed one", async () => {
    const api = client();
    const ok = await api.post({ source: "agent", type: "COMMENT", text: "Exclude Acme", originalText: "Revenue!C7 = 1,350,000", sheetAnchor: { ...ANCHOR, range: "$c$7" } });
    expect(ok.status).toBe(201);
    const stored = await api.stored(ok.body.ids![0]!);
    expect(stored?.sheetAnchor).toEqual(ANCHOR);
    expect(stored?.blockId).toBe("sheet");

    const bad = await api.post({ source: "agent", type: "COMMENT", text: "x", originalText: "y", sheetAnchor: { ...ANCHOR, range: "A:A" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("sheetAnchor");
  });

  test("PATCH cannot clear the anchor or store a malformed one", async () => {
    const api = client();
    const ok = await api.post({ source: "agent", type: "COMMENT", text: "Exclude Acme", originalText: "Revenue!C7 = 1,350,000", sheetAnchor: ANCHOR });
    const id = ok.body.ids![0]!;
    const nulled = await api.patch(id, { sheetAnchor: null });
    expect(nulled.status).toBe(400);
    expect(nulled.body.error).toContain("sheetAnchor");
    expect((await api.patch(id, { sheetAnchor: { ...ANCHOR, fingerprint: "x".repeat(201) } })).status).toBe(400);
    expect((await api.stored(id))?.sheetAnchor).toEqual(ANCHOR);

    const moved = await api.patch(id, { sheetAnchor: { ...ANCHOR, range: "d9:b4", fingerprint: "North" } });
    expect(moved.status).toBe(200);
    expect(((await api.stored(id))?.sheetAnchor as { range: string }).range).toBe("B4:D9");
  });
});
