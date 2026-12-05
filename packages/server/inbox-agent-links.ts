/**
 * The address in every link the Inbox hands an agent (#4082, #4017): the `url`
 * of `send_message`, `read_thread` and the other MCP answers, and of the replies
 * the bridge delivers to a session. The person often reads an agent's words on
 * a phone or another computer, where `http://localhost:<port>/` opens nothing.
 *
 * In order:
 *  1. the address the person set (`inboxPublicUrl` / PLANNOTATOR_INBOX_PUBLIC_URL,
 *     `resolveInboxPublicUrl` in packages/shared/config.ts), read once per start;
 *  2. the Inbox's own tailnet address while "Over your tailnet" serves it
 *     (inbox-tailscale.ts `url()`: the MagicDNS name `tailscale serve` printed,
 *     null while off or failing);
 *  3. the Inbox's own local address, as before.
 *
 * Never from a request: no Host header or forwarded header ever names it, so a
 * client cannot choose the address another agent is handed. A link carries no
 * secret: the tailnet address opens only for the machine's owner.
 *
 * A tailnet link opened in a browser on this computer lands on the local
 * address again (`inboxCanonicalRedirect` with `ownNode`, inbox-canonical.ts),
 * so this computer keeps one Inbox origin.
 */
export function inboxAgentBaseUrl(addresses: { configured: string | undefined; tailnet: string | null; local: string }): string {
  return addresses.configured || addresses.tailnet || addresses.local;
}

/** A thread's link: the base above plus `#thread=<id>`, the form the window opens. */
export function inboxThreadLink(base: string, threadId: string): string {
  return `${base}#thread=${threadId}`;
}
