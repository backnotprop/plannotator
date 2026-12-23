/**
 * A remote on a bare SSH nickname (`git@forgejo-alias:alice/private-repo.git`)
 * names no forge on its own. Its real host is the `HostName` of the first
 * matching `Host` block in the person's ssh config (#4700), and until that is
 * known the Inbox treats the project as if it were on github.com.
 */
import { describe, expect, test } from "bun:test";
import { parseRemoteHost } from "./repo";

const CONFIG = [
	"Host forgejo-alias",
	"\tHostName forgejo.example.com",
	"\tUser git",
	"",
	"Host codeberg-alias codeberg-backup",
	"\tHostName codeberg.org",
].join("\n");

const hostOf = (remote: string, config: string | null = CONFIG) => parseRemoteHost(remote, config);

describe("a remote host that is a bare SSH nickname", () => {
	test("resolves through the ssh config's HostName", () => {
		expect(hostOf("git@forgejo-alias:alice/private-repo.git")).toBe("forgejo.example.com");
		expect(hostOf("ssh://forgejo-alias/alice/private-repo.git")).toBe("forgejo.example.com");
	});

	test("matches a Host line with several patterns", () => {
		expect(hostOf("git@codeberg-alias:alice/private-repo.git")).toBe("codeberg.org");
		expect(hostOf("git@codeberg-backup:alice/private-repo.git")).toBe("codeberg.org");
	});

	test("the same alias twice keeps the first HostName, as ssh does", () => {
		const twice = ["Host forgejo-alias", "  HostName first.example.com", "Host forgejo-alias", "  HostName second.example.com"].join("\n");
		expect(hostOf("git@forgejo-alias:alice/private-repo.git", twice)).toBe("first.example.com");
	});

	test("a remote already written with a full hostname is left alone", () => {
		const config = ["Host forgejo.example.com", "  HostName wrong.example.com"].join("\n");
		expect(hostOf("git@forgejo.example.com:alice/private-repo.git", config)).toBe("forgejo.example.com");
	});

	test("an alias the config does not name, or no config at all, stays as written", () => {
		expect(hostOf("git@unknown-alias:alice/private-repo.git")).toBe("unknown-alias");
		expect(hostOf("git@unknown-alias:alice/private-repo.git", null)).toBe("unknown-alias");
	});
});
