/**
 * Which pictures may be fetched (forge-avatar-host.ts). What regresses: a third party (Gravatar, a CDN) or a host that
 * only looks like the forge's (a longer name, a path, a user name in the URL, plain http) passing as the forge's own.
 */
import { describe, expect, test } from "bun:test";
import { isForgeAvatarUrl } from "./forge-avatar-host";

describe("isForgeAvatarUrl", () => {
  test("the forge's own picture hosts pass", () => {
    expect(isForgeAvatarUrl("https://avatars.githubusercontent.com/u/1?v=4", "github.com")).toBe(true);
    expect(isForgeAvatarUrl("https://avatars.githubusercontent.com/u/1", "GitHub.com")).toBe(true);
    expect(isForgeAvatarUrl("https://gitlab.com/uploads/-/system/user/avatar/7/a.png", "gitlab.com")).toBe(true);
    expect(isForgeAvatarUrl("https://ghe.corp.example/avatars/u/3", "ghe.corp.example")).toBe(true);
    expect(isForgeAvatarUrl("https://avatars.ghe.corp.example/u/3", "ghe.corp.example")).toBe(true);
    // A self-managed forge on its own port.
    expect(isForgeAvatarUrl("https://git.corp.example:8443/uploads/a.png", "git.corp.example")).toBe(true);
    expect(isForgeAvatarUrl("https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/0/a/128", "bitbucket.org")).toBe(true);
  });

  test("a third party, or a host that only looks like the forge's, does not", () => {
    const refused: [string, string][] = [
      ["https://secure.gravatar.com/avatar/abc?s=80", "github.com"],
      ["https://secure.gravatar.com/avatar/abc?s=80", "gitlab.com"],
      ["https://www.gravatar.com/avatar/abc", "bitbucket.org"],
      ["https://cdn.example.net/u/1.png", "github.com"],
      ["https://avatars.githubusercontent.com/u/1", "gitlab.com"],
      ["https://avatars.githubusercontent.com/u/1", "ghe.corp.example"],
      ["https://avatars.githubusercontent.com.evil.example/u/1", "github.com"],
      ["https://evil.example/avatars.githubusercontent.com/u/1", "github.com"],
      ["https://gitlab.com.evil.example/a.png", "gitlab.com"],
      ["https://evilgitlab.com/a.png", "gitlab.com"],
      ["https://avatars.githubusercontent.com@evil.example/u/1", "github.com"],
      ["https://user:pw@avatars.githubusercontent.com/u/1", "github.com"],
      ["http://avatars.githubusercontent.com/u/1", "github.com"],
      ["https://avatars.githubusercontent.com:8443/u/1", "github.com"],
      ["https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/0/a/128", "github.com"],
      ["https://other--service.us-west-2.prod.public.atl-paas.net/a.png", "bitbucket.org"],
      ["https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net.evil.example/a", "bitbucket.org"],
      ["not a url", "github.com"],
      ["https://gitlab.com/a.png", "gitlab.com/evil"],
      ["https://gitlab.com/a.png", ""],
    ];
    for (const [url, host] of refused) expect([url, host, isForgeAvatarUrl(url, host)]).toEqual([url, host, false]);
  });
});
