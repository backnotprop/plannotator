/**
 * Profile hover cards through the ref cards' reader (ref-cards.ts + profile-cards.ts): a user, an organisation, a
 * GitLab user and group, a name nobody has, a site page, and a host this computer does not read. Shared by the Bun
 * suite (packages/shared/profile-cards.test.ts) and the Pi mirror (apps/pi-extension/server/profile-cards.test.ts,
 * which runs the vendored copy), so both runtimes answer the same. Every CLI call goes to a scripted runner: no test
 * runs gh or glab, and no avatar is fetched.
 */
import { describe, expect, test } from "bun:test";

type Cli = "gh" | "glab";
interface Result {
  stdout: string;
  stderr: string;
  exitCode: number;
}
type Run = (cli: Cli, args: string[], env?: Record<string, string>) => Promise<Result>;
interface Cards {
  get(href: string): Promise<{ ok: boolean; error?: string; data?: unknown } | null>;
}
/** `createRefCards` of the runtime under test. */
export type CreateProfileRefCards = (options: { run: Run; avatar: (url: string) => Promise<string | null> }) => Cards;

const ok = (body: unknown): Result => ({ stdout: JSON.stringify(body), stderr: "", exitCode: 0 });
const arg = (args: string[], name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);

export function defineProfileCardScenarios(runtime: string, create: CreateProfileRefCards): void {
  /** A runner that answers `gh auth status` / `glab auth status` with `signedIn` and every API read with `api`. */
  function stub(api: (cli: Cli, args: string[]) => Result, signedIn: { gh?: string[]; glab?: string[] } = {}) {
    const calls: { cli: Cli; args: string[] }[] = [];
    const run: Run = async (cli, args) => {
      calls.push({ cli, args });
      if (args[0] === "auth") {
        if (cli === "gh") return ok({ hosts: Object.fromEntries((signedIn.gh ?? ["github.com"]).map((h) => [h, [{ state: "success", active: true, login: "charlie" }]])) });
        return { stdout: "", stderr: (signedIn.glab ?? ["gitlab.com"]).map((h) => `${h}\n  ✓ Logged in to ${h} as bob`).join("\n"), exitCode: 0 };
      }
      return api(cli, args);
    };
    const avatars: string[] = [];
    const cards = create({ run, avatar: async (url) => (avatars.push(url), "data:image/png;base64,AAAA") });
    return { cards, calls, avatars, apiCalls: () => calls.filter((c) => c.args[0] === "api") };
  }

  describe(`profile cards (${runtime})`, () => {
    test("a GitHub user: one read-only query with the host named, the card's fields, the avatar inlined", async () => {
      const { cards, apiCalls, avatars } = stub(() =>
        ok({
          data: {
            repositoryOwner: {
              __typename: "User",
              login: "charlie-dunn",
              url: "https://github.com/charlie-dunn",
              avatarUrl: "https://avatars.githubusercontent.com/u/7?s=96",
              name: "Charlie Dunn",
              bio: "Builds  harbors\nand docs. " + "x".repeat(400),
              company: "@harbor-labs",
              location: "Lisbon",
              followers: { totalCount: 1204 },
            },
          },
        }),
      );
      const result = await cards.get("https://github.com/charlie-dunn");
      expect(result?.ok).toBe(true);
      const d = result!.data as Record<string, unknown>;
      expect(d).toMatchObject({ platform: "profile", forge: "github", kind: "user", login: "charlie-dunn", name: "Charlie Dunn", title: "Charlie Dunn", company: "@harbor-labs", location: "Lisbon", followers: 1204, url: "https://github.com/charlie-dunn" });
      expect(d.avatarUrl).toBe("data:image/png;base64,AAAA");
      expect(avatars).toEqual(["https://avatars.githubusercontent.com/u/7?s=96"]);
      // Whitespace folded and the bio cut, never mid-word.
      expect(String(d.bio).startsWith("Builds harbors and docs.")).toBe(true);
      expect(String(d.bio).length).toBeLessThanOrEqual(281);
      const [call] = apiCalls();
      expect(call!.cli).toBe("gh");
      expect(call!.args.slice(0, 4)).toEqual(["api", "graphql", "--hostname", "github.com"]);
      expect(arg(call!.args, "query")!.startsWith("query")).toBe(true);
      expect(arg(call!.args, "login")).toBe("charlie-dunn");
      // The answer is cached: a second hover runs nothing.
      await cards.get("https://github.com/charlie-dunn");
      expect(apiCalls().length).toBe(1);
    });

    test("a GitHub organisation: the kind says so, its description stands in for the bio, no followers", async () => {
      const { cards } = stub(() =>
        ok({ data: { repositoryOwner: { __typename: "Organization", login: "harbor-labs", url: "https://github.com/harbor-labs", avatarUrl: "https://evil.example/a.png", name: "Harbor Labs", description: "Docks for docs.", location: null } } }),
      );
      const d = (await cards.get("https://github.com/harbor-labs"))!.data as Record<string, unknown>;
      expect(d).toMatchObject({ kind: "org", name: "Harbor Labs", bio: "Docks for docs.", followers: null, company: "" });
      // An avatar off GitHub's own avatar host is never fetched.
      expect(d.avatarUrl).toBeNull();
    });

    test("no such account: no card (not_found), whether GitHub answers null or a 404", async () => {
      const nulled = stub(() => ok({ data: { repositoryOwner: null } }));
      expect(await nulled.cards.get("https://github.com/nobody-here")).toMatchObject({ ok: false, error: "not_found" });
      const refused = stub(() => ({ stdout: "", stderr: "gh: Could not resolve to a User with the login of 'nobody-here'. (HTTP 404)", exitCode: 1 }));
      expect(await refused.cards.get("https://github.com/nobody-here")).toMatchObject({ ok: false, error: "not_found" });
    });

    test("a site page or a name GitHub cannot have runs nothing and is not a profile", async () => {
      const { cards, calls } = stub(() => ok({}));
      expect(await cards.get("https://github.com/settings")).toBeNull();
      expect(await cards.get("https://github.com/harbor_pete")).toBeNull();
      expect(calls).toEqual([]);
    });

    test("a host this computer's CLI is not signed in to runs no query", async () => {
      const { cards, apiCalls } = stub(() => ok({}), { gh: ["github.com"], glab: ["gitlab.com"] });
      expect(await cards.get("https://github.evil.example/charlie")).toMatchObject({ ok: false, error: "unsupported" });
      expect(await cards.get("https://gitlab.evil.example/charlie")).toMatchObject({ ok: false, error: "unsupported" });
      expect(apiCalls()).toEqual([]);
    });

    test("GitLab: a user on a signed-in host, read with glab and its host; a group when no user has the name", async () => {
      const { cards, apiCalls } = stub(
        (_cli, args) =>
          arg(args, "username") === "bob_tully"
            ? ok({ data: { user: { username: "bob_tully", name: "Bob Tully", avatarUrl: "/uploads/-/system/user/avatar/3/a.png", webUrl: "https://gitlab.acme.dev/bob_tully", bio: "Ledgers.", location: "Porto", organization: "Quill" }, group: null } })
            : ok({ data: { user: null, group: { fullPath: "quill-docs", name: "Quill Docs", description: "The docs group.", avatarUrl: null, webUrl: "https://gitlab.acme.dev/quill-docs" } } }),
        { glab: ["gitlab.acme.dev"] },
      );
      const user = await cards.get("https://gitlab.acme.dev/bob_tully");
      expect(user!.data).toMatchObject({ forge: "gitlab", kind: "user", login: "bob_tully", name: "Bob Tully", company: "Quill", location: "Porto", followers: null, avatarUrl: "data:image/png;base64,AAAA" });
      expect(apiCalls()[0]!.cli).toBe("glab");
      expect(apiCalls()[0]!.args.slice(0, 3)).toEqual(["api", "--hostname", "gitlab.acme.dev"]);
      const group = await cards.get("https://gitlab.acme.dev/quill-docs");
      expect(group!.data).toMatchObject({ kind: "org", login: "quill-docs", bio: "The docs group.", avatarUrl: null });
    });

    test("GitLab: an avatar on Gravatar is never fetched (it would learn who was hovered); the card has none", async () => {
      const { cards, avatars } = stub(() =>
        ok({ data: { user: { username: "bob_tully", name: "Bob Tully", avatarUrl: "https://secure.gravatar.com/avatar/0a1b2c?s=80&d=identicon", webUrl: "https://gitlab.com/bob_tully", bio: "", location: "", organization: "" }, group: null } }),
      );
      const user = await cards.get("https://gitlab.com/bob_tully");
      expect(user).toMatchObject({ ok: true, data: { login: "bob_tully", avatarUrl: null } });
      expect(avatars).toEqual([]);
    });

    test("GitLab: neither a user nor a group is no card", async () => {
      const { cards } = stub(() => ok({ data: { user: null, group: null } }));
      expect(await cards.get("https://gitlab.com/nobody")).toMatchObject({ ok: false, error: "not_found" });
    });
  });
}
