/**
 * Which links are a person's or an organisation's profile (forge-profile-card.ts): the only links that may make the
 * server ask gh / glab about an account. A repo, an issue, a site page or a name the forge cannot have is not one.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { learnGitlabHosts } from "./forge-refs";
import { parseForgeRefUrl } from "./forge-ref-card";
import { parseForgeProfileUrl } from "./forge-profile-card";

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
