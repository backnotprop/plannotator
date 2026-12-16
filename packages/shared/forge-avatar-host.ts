/**
 * Where a person's profile picture may be fetched from: only the site the pull request or link is on, never a third
 * party such as Gravatar (the owner, 2026-12-01). Any other picture is not fetched, and the person's initial shows.
 *
 * A forge's own picture hosts:
 * - the forge host itself (a self-managed GitLab's `/uploads/…`, a GitHub Enterprise server's `/avatars/…`);
 * - `avatars.<forge host>` (a GitHub Enterprise server with subdomain isolation, GitHub Enterprise Cloud on ghe.com);
 * - github.com: `avatars.githubusercontent.com`;
 * - bitbucket.org: Atlassian's account picture service, `avatar-management--avatars.<region>.prod.public.atl-paas.net`.
 *
 * https only, with no user name or password in the URL. The host is compared as the parsed URL's hostname, exactly. On
 * the forge's own name any port is accepted (a self-managed forge can serve on :8443; the caller checks the port it
 * expects); on every other host only the default port.
 */

const ATLASSIAN_AVATARS = /^avatar-management--avatars\.[a-z0-9-]+\.prod\.public\.atl-paas\.net$/;

/** The forge host's hostname, lowercased without a port; null when `forgeHost` is not a plain host name. */
function forgeHostname(forgeHost: string): string | null {
  if (!forgeHost || /[/?#@\\\s]/.test(forgeHost)) return null;
  try {
    return new URL(`https://${forgeHost}/`).hostname;
  } catch {
    return null;
  }
}

/** Whether `url` is a picture on the forge's own hosts (see above): the only pictures that may be fetched. */
export function isForgeAvatarUrl(url: string | URL, forgeHost: string): boolean {
  const forge = forgeHostname(forgeHost);
  if (!forge) return false;
  let target: URL;
  try {
    target = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  if (target.protocol !== "https:" || target.username || target.password) return false;
  const host = target.hostname;
  if (host === forge) return true;
  if (target.port !== "") return false;
  if (host === `avatars.${forge}`) return true;
  if (forge === "github.com") return host === "avatars.githubusercontent.com";
  if (forge === "bitbucket.org") return ATLASSIAN_AVATARS.test(host);
  return false;
}
