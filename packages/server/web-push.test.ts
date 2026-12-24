/**
 * The push a browser's service takes and only that browser reads. What regresses: a body no browser can open, a
 * signature every service refuses, or this computer posting to an address that is no push service.
 */
import { expect, test } from "bun:test";
import { createPublicKey, verify } from "node:crypto";
import { createWebPushSender, encryptWebPush, newWebPushKey, parseWebPushSubscription, WEB_PUSH_TEXT_BYTES, webPushPublicKey } from "./web-push";

const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };

test("encrypts as RFC 8291's example does, byte for byte", () => {
  const text = Buffer.concat([Buffer.from("When I grow up, I want to be a watermelon"), Buffer.from([2])]);
  const body = encryptWebPush(text, keys, Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  expect(body.toString("base64url")).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

test("signs for the service it posts to, and every text has one size", async () => {
  const key = newWebPushKey();
  const posts: { headers: Headers; body: Uint8Array }[] = [];
  const sender = createWebPushSender(key, {
    fetch: (async (_url: unknown, init: RequestInit) => {
      posts.push({ headers: new Headers(init.headers), body: init.body as Uint8Array });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch,
  });
  const to = { endpoint: "https://web.push.apple.com/abc", keys };
  expect(await sender.send(to, "a", "questions", 60)).toBe(201);
  await sender.send(to, "a much longer text ".repeat(20), "questions", 60);
  expect(posts[0]!.body.length).toBe(posts[1]!.body.length);
  expect(posts[0]!.body.length).toBeLessThanOrEqual(4096);
  expect(posts[0]!.body.length).toBeGreaterThan(WEB_PUSH_TEXT_BYTES);
  const [, token, k] = /^vapid t=(.+), k=(.+)$/.exec(posts[0]!.headers.get("authorization")!)!;
  expect(k).toBe(webPushPublicKey(key));
  const [head, claims, signature] = token!.split(".");
  const said = JSON.parse(Buffer.from(claims!, "base64url").toString());
  expect(said.aud).toBe("https://web.push.apple.com");
  expect(said.exp - Date.now() / 1000).toBeLessThan(24 * 60 * 60);
  const { d: _private, ...pub } = key;
  expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: pub, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
});

test("takes a push service's address only", () => {
  const of = (endpoint: string) => parseWebPushSubscription({ endpoint, keys });
  expect(of("https://web.push.apple.com/abc")).toEqual({ endpoint: "https://web.push.apple.com/abc", keys });
  expect(of("https://fcm.googleapis.com/fcm/send/abc")).not.toBeNull();
  for (const bad of ["http://web.push.apple.com/abc", "https://push.apple.com.example.com/abc", "https://127.0.0.1/abc", "https://web.push.apple.com:8443/abc", "https://evilpush.apple.com.ts.net/", "no"]) expect(of(bad)).toBeNull();
  expect(parseWebPushSubscription({ endpoint: "https://web.push.apple.com/abc", keys: { ...keys, auth: "AA" } })).toBeNull();
});
