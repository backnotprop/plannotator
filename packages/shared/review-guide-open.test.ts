import { describe, expect, test } from "bun:test";
import { doorSessionUrl } from "./inbox/cf-access-door";
import { reviewReaderUrl } from "./review-guide-open";

describe("review --guide: the reader's URL", () => {
  test("keeps the guide on every address a session is served at", () => {
    const urls = [
      "http://localhost:4123",
      // remote mode: a public URL behind a path, and an advertised host
      "https://review.example.com/plannotator/",
      "http://devbox:19432",
      // --tailscale: the served address
      "https://studio.tail1234.ts.net/",
      // --cloudflare-access: the session's door
      doorSessionUrl("sessions.example.com", "k3yk3yk3yk3yk3yk3yk3yk"),
    ];
    for (const url of urls) {
      const reader = new URL(reviewReaderUrl(url, "1796127932478-harbor-limits"));
      const bare = new URL(url);
      expect(reader.searchParams.get("guide")).toBe("1796127932478-harbor-limits");
      expect(`${reader.origin}${reader.pathname}`).toBe(`${bare.origin}${bare.pathname}`);
    }
  });

  test("keeps a query the address already has, and is the address itself without a guide", () => {
    const reader = new URL(reviewReaderUrl("https://review.example.com/?team=ops", "g1"));
    expect(reader.searchParams.get("team")).toBe("ops");
    expect(reader.searchParams.get("guide")).toBe("g1");
    expect(reviewReaderUrl("http://localhost:4123", undefined)).toBe("http://localhost:4123");
  });
});
