export interface RepoInfo {
	/** Display string (e.g., "backnotprop/plannotator" or "my-project") */
	display: string;
	/** Current git branch (if in a git repo) */
	branch?: string;
	/** Host of the git remote (e.g., "github.com", "gitlab.com"). Populated */
	/** only when the remote URL is parseable; absent for directory-only fallbacks. */
	host?: string;
}

/**
 * Parse org/repo from a git remote URL
 *
 * Handles:
 * - SSH: git@github.com:org/repo.git
 * - HTTPS: https://github.com/org/repo.git
 * - SSH with port: ssh://git@github.com:22/org/repo.git
 * - GitLab subgroups: git@gitlab.com:group/subgroup/project.git
 */
export function parseRemoteUrl(remote: string): string | null {
	// A trailing `/` (`https://host/org/repo/`, `…/repo.git/`) is not part of the name.
	const url = remote?.trim().replace(/\/+$/, "");
	if (!url) return null;

	// SSH with port: ssh://git@host:22/path.git — strip scheme+host+port
	const sshPortMatch = url.match(/^ssh:\/\/[^/]+(?::\d+)?\/(.+?)(?:\.git)?$/);
	if (sshPortMatch) return sshPortMatch[1];

	// SSH format: git@host:path.git — capture full path after ':'
	// Reject URLs with :// scheme (HTTPS with non-standard ports like :8443)
	if (!url.includes("://")) {
		const sshMatch = url.match(/:([^/][^:]*?)(?:\.git)?$/);
		if (sshMatch) return sshMatch[1];
	}

	// HTTPS format: https://host/path.git — capture full path after host
	const httpsMatch = url.match(/^https?:\/\/[^/]+\/(.+?)(?:\.git)?$/);
	if (httpsMatch) return httpsMatch[1];

	return null;
}

/**
 * Parse the host from a git remote URL. Returns null when the shape
 * doesn't match a known remote form. Used to identify the forge
 * (github.com, gitlab.com, self-hosted) so inline mention / issue
 * refs can link to the correct destination instead of assuming GitHub.
 *
 * `sshConfig` is the text of the person's ssh config. An SSH remote's host
 * may be a bare nickname (`git@forgejo-alias:alice/private-repo.git`,
 * `ssh://forgejo-alias/alice/private-repo.git`): the config's `HostName` is
 * the real host (#4700). A dotted host is the hostname already and is left
 * alone, and an `https` host is never an SSH nickname.
 */
export function parseRemoteHost(url: string, sshConfig?: string | null): string | null {
	if (!url) return null;
	// ssh://git@host:port/path
	const sshPort = url.match(/^ssh:\/\/(?:[^@/]+@)?([^:/?#]+)/i);
	if (sshPort) return resolveSshHost(sshPort[1]!, sshConfig);
	// git@host:path
	if (!url.includes('://')) {
		const ssh = url.match(/^[^@\s]+@([^:\s]+):/);
		if (ssh) return resolveSshHost(ssh[1]!, sshConfig);
	}
	// https://[user[:token]@]host/path — userinfo is not part of the host
	const https = url.match(/^https?:\/\/(?:[^@/]+@)?([^/:?#]+)/i);
	if (https) return https[1];
	return null;
}

/** Whether a remote host is a bare SSH nickname that the ssh config may rename. */
export function isSshNickname(host: string | null | undefined): host is string {
	return !!host && /^[A-Za-z0-9_-]+$/.test(host);
}

/** A remote URL's host, with a bare SSH nickname resolved through the ssh config text. */
function resolveSshHost(host: string, config: string | null | undefined): string {
	if (!config || !isSshNickname(host)) return host;
	return sshConfigHostName(host, config) ?? host;
}

/**
 * The `HostName` an ssh config gives a nickname, or null. Read the way ssh
 * reads the file: `Host` starts a block that may list several patterns, the
 * first matching block that sets `HostName` wins (a repeated alias keeps its
 * first host), and `Match` ends the block before it because its conditions
 * are not modeled here.
 */
function sshConfigHostName(alias: string, config: string): string | null {
	const wanted = alias.toLowerCase();
	let patterns: string[] | null = null;
	for (const raw of config.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const statement = line.match(/^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.*)$/);
		if (!statement) continue;
		const keyword = statement[1]!.toLowerCase();
		const value = statement[2]!.trim();
		if (keyword === 'host') {
			patterns = value.split(/\s+/).filter(Boolean);
			continue;
		}
		if (keyword === 'match') {
			patterns = null;
			continue;
		}
		if (keyword !== 'hostname' || !patterns || !hostPatternsMatch(patterns, wanted)) continue;
		const hostname = value.split(/\s+/)[0]!.replace(/%h/gi, alias);
		if (hostname && !hostname.includes('%')) return hostname;
	}
	return null;
}

/** A `Host` line's patterns: shell globs, where a matching `!` pattern excludes the whole line. */
function hostPatternsMatch(patterns: readonly string[], host: string): boolean {
	let matched = false;
	for (const pattern of patterns) {
		if (pattern.startsWith('!')) {
			if (sshGlob(pattern.slice(1).toLowerCase(), host)) return false;
		} else if (sshGlob(pattern.toLowerCase(), host)) {
			matched = true;
		}
	}
	return matched;
}

/** The `*` and `?` wildcards ssh allows in a `Host` pattern. */
function sshGlob(pattern: string, value: string): boolean {
	const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
	return new RegExp(`^${source}$`).test(value);
}

/**
 * Get directory name from path
 */
export function getDirName(path: string): string | null {
	if (!path) return null;
	const trimmed = path.trim().replace(/\/+$/, "");
	const parts = trimmed.split("/");
	return parts[parts.length - 1] || null;
}
