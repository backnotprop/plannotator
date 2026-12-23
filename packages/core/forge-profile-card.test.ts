/**
 * Which links are a person's or an organisation's profile (forge-profile-card.ts): the only links that may make the
 * server ask gh / glab about an account. A repo, an issue, a site page or a name the forge cannot have is not one.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { learnGitlabHosts } from "./forge-refs";
import { parseForgeRefUrl } from "./forge-ref-card";
import { parseForgeProfileUrl, parseXProfileUrl } from "./forge-profile-card";

afterEach(() => learnGitlabHosts([]));

describe("parseForgeProfileUrl", () => {
  test("a GitHub login is a profile, with its host and the login as written", () => {
    expect(parseForgeProfileUrl("https://github.com/charlie-dunn")).toEqual({ platform: "github", host: "github.com", owner: "charlie-dunn", repo: "", number: 0, kind: "profile" });
    expect(parseForgeProfileUrl("https://github.com/harbor-labs/")?.owner).toBe("harbor-labs");
    expect(parseForgeProfileUrl("https://github.com/BobTully?tab=repositories")?.owner).toBe("BobTully");
    expect(parseForgeProfileUrl("https://github.acme.dev/charlie")?.host).toBe("github.acme.dev");
  });

  test("a repo, an issue or a deeper page is not a profile", () => {
    expect(parseForgeProfileUrl("https://github.com/harbor-labs/harbor")).toBeNull();
    expect(parseForgeProfileUrl("https://github.com/harbor-labs/harbor/issues/12")).toBeNull();
    expect(parseForgeProfileUrl("https://github.com/")).toBeNull();
    // The issue link is the issue card's, never a profile's.
    expect(parseForgeRefUrl("https://github.com/harbor-labs/harbor/pull/7")).not.toBeNull();
  });

  test("GitHub's own pages are never asked about", () => {
    for (const page of ["settings", "features", "explore", "topics", "marketplace", "orgs", "sponsors", "login", "pricing", "about", "notifications", "new", "search", "pulls", "issues", "Settings"]) {
      expect(parseForgeProfileUrl(`https://github.com/${page}`)).toBeNull();
    }
  });

  test("a name GitHub cannot have is not a profile", () => {
    for (const name of ["harbor_pete", "-charlie", "charlie-", "char--lie", "a".repeat(40), "bob.tully"]) {
      expect(parseForgeProfileUrl(`https://github.com/${name}`)).toBeNull();
    }
    expect(parseForgeProfileUrl("https://github.com/" + "a".repeat(39))).not.toBeNull();
  });

  test("only https, no credentials, no port on the public hosts, and never a host that only looks like one", () => {
    expect(parseForgeProfileUrl("http://github.com/charlie")).toBeNull();
    expect(parseForgeProfileUrl("https://bob@github.com/charlie")).toBeNull();
    expect(parseForgeProfileUrl("https://github.com:8443/charlie")).toBeNull();
    expect(parseForgeProfileUrl("https://github.com-evil.example/charlie")).toBeNull();
    expect(parseForgeProfileUrl("https://example.com/charlie")).toBeNull();
    expect(parseForgeProfileUrl("https://bitbucket.org/charlie")).toBeNull();
  });

  test("GitLab: a user or group name on gitlab.com or a GitLab host the window knows; its routes are not", () => {
    expect(parseForgeProfileUrl("https://gitlab.com/bob_tully")).toEqual({ platform: "gitlab", host: "gitlab.com", owner: "bob_tully", repo: "", number: 0, kind: "profile" });
    expect(parseForgeProfileUrl("https://gitlab.acme.dev/charlie.dunn")?.platform).toBe("gitlab");
    expect(parseForgeProfileUrl("https://git.acme.dev/charlie")).toBeNull();
    learnGitlabHosts(["git.acme.dev"]);
    expect(parseForgeProfileUrl("https://git.acme.dev/charlie")?.host).toBe("git.acme.dev");
    for (const route of ["-", "explore", "help", "admin", "dashboard", "users", "groups", "search"]) {
      expect(parseForgeProfileUrl(`https://gitlab.com/${route}`)).toBeNull();
    }
    expect(parseForgeProfileUrl("https://gitlab.com/harbor/fern-api")).toBeNull();
    expect(parseForgeProfileUrl("https://gitlab.com/charlie.git")).toBeNull();
    expect(parseForgeProfileUrl("https://gitlab.com/.charlie")).toBeNull();
  });
});

describe("parseXProfileUrl", () => {
  test("an X or Twitter profile, on any of their hosts, is the handle as written", () => {
    for (const href of ["https://x.com/harbor_pete", "https://twitter.com/harbor_pete/", "https://www.x.com/harbor_pete?s=20", "https://mobile.twitter.com/harbor_pete"]) {
      expect(parseXProfileUrl(href)).toEqual({ platform: "x", host: "x.com", owner: "harbor_pete", repo: "", number: 0, kind: "profile" });
    }
  });

  test("a post is not a profile, nor is one of X's own pages", () => {
    expect(parseXProfileUrl("https://x.com/harbor_pete/status/2093419561077154287")).toBeNull();
    for (const page of ["home", "explore", "search", "i", "notifications", "messages", "settings", "compose", "intent", "hashtag", "login", "tos", "privacy", "Home"]) {
      expect(parseXProfileUrl(`https://x.com/${page}`)).toBeNull();
    }
    expect(parseXProfileUrl("https://x.com/i/flow/login")).toBeNull();
  });

  test("a name X cannot have, another host, or a link that is not plain https is not one", () => {
    expect(parseXProfileUrl("https://x.com/harbor-pete")).toBeNull();
    expect(parseXProfileUrl("https://x.com/harborpetethesixth")).toBeNull();
    expect(parseXProfileUrl("http://x.com/harbor_pete")).toBeNull();
    expect(parseXProfileUrl("https://x.com:8443/harbor_pete")).toBeNull();
    expect(parseXProfileUrl("https://x.com.evil.example/harbor_pete")).toBeNull();
    expect(parseXProfileUrl("https://github.com/harbor-pete")).toBeNull();
  });
});
