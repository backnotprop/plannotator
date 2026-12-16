/** Where voice's `api` engine posts for each way a person writes config.json `inboxVoice.apiUrl` (#3932). */
import { describe, expect, test } from "bun:test";
import { resolveVoiceEndpoint } from "./inbox-voice-endpoint";

describe("an own address", () => {
  test.each([
    ["with /v1", "http://127.0.0.1:8000/v1", "http://127.0.0.1:8000/v1/audio/transcriptions"],
    ["with /v1 and a trailing slash", "http://127.0.0.1:8000/v1/", "http://127.0.0.1:8000/v1/audio/transcriptions"],
    ["the server alone: its /v1", "http://localhost:8000", "http://localhost:8000/v1/audio/transcriptions"],
    ["the server alone with a trailing slash", "http://localhost:8000/", "http://localhost:8000/v1/audio/transcriptions"],
    ["another base path, kept", "https://speech.example.com/openai/v1", "https://speech.example.com/openai/v1/audio/transcriptions"],
    ["the full transcriptions address", "https://speech.example.com/v1/audio/transcriptions", "https://speech.example.com/v1/audio/transcriptions"],
    ["IPv6 loopback over http", "http://[::1]:9000/v1", "http://[::1]:9000/v1/audio/transcriptions"],
    ["plain http to another computer at home", "http://192.168.1.20:8000", "http://192.168.1.20:8000/v1/audio/transcriptions"],
    ["plain http to a .local name", "http://studio.local:8000/v1", "http://studio.local:8000/v1/audio/transcriptions"],
  ])("%s", (_name, raw, url) => {
    expect(resolveVoiceEndpoint(raw)).toMatchObject({ kind: "custom", url });
  });
});
