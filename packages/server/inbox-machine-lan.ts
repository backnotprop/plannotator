import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

function privateIpv4(host: string): boolean {
  if (!isIPv4(host)) return false;
  const [a, b] = host.split(".").map(Number);
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
}

/** Accept only a literal private IPv4 HTTP origin. No DNS, credentials, or URL path. */
export function machineLanOrigin(raw: string): string | null {
  const match = /^http:\/\/([\d.]+)(?::(\d{1,5}))?\/?$/i.exec(raw.trim());
  if (!match?.[1] || !privateIpv4(match[1])) return null;
  const port = Number(match[2] ?? 80);
  return port > 0 && port <= 65535 ? new URL(raw.trim()).origin : null;
}

const ipv4Number = (address: string): number => address.split(".").reduce((n, octet) => (n << 8) | Number(octet), 0);

/** A peer must be on the chosen interface's current, directly connected subnet. */
export function machineLanContains(local: string, peer: string, interfaces = networkInterfaces()): boolean {
  if (!privateIpv4(local) || !privateIpv4(peer)) return false;
  return Object.values(interfaces).some((entries) => entries?.some((entry) => {
    if (entry.internal || entry.family !== "IPv4" || entry.address !== local || entry.netmask === "0.0.0.0") return false;
    const mask = ipv4Number(entry.netmask);
    return (ipv4Number(local) & mask) === (ipv4Number(peer) & mask);
  }));
}

/** A separate HTTP socket for authenticating machine peers, never a second Inbox window. */
export function createMachineLan(raw: string | undefined, door: (req: Request, peer: string) => Response | Promise<Response>, maxRequestBodySize?: number) {
  let server: ReturnType<typeof Bun.serve> | null = null;
  const origin = typeof raw === "string" ? machineLanOrigin(raw) : null;
  const address = origin ? new URL(origin) : null;
  const accepts = (peer: string) => !!address && machineLanContains(address.hostname, peer);
  let retry: ReturnType<typeof setTimeout> | null = null;
  let said = false;
  const start = () => {
    if (!raw || server || retry) return;
    if (!address) {
      console.error("Plannotator Inbox: inboxMachineLan must be a private IPv4 HTTP origin, like http://192.168.1.2:4310.");
      return;
    }
    try {
      if (!accepts(address.hostname)) throw new Error("the configured LAN interface is not available");
      server = Bun.serve({
        hostname: address.hostname,
        port: Number(address.port || 80),
        idleTimeout: 0,
        maxRequestBodySize,
        fetch(req, listener) {
          const peer = listener.requestIP(req)?.address;
          if (!peer || !accepts(peer) || req.headers.get("host") !== address.host) return new Response(null, { status: 404 });
          return door(req, peer);
        },
      });
    } catch (error) {
      if (!said) console.error(`Plannotator Inbox: could not listen for machine links on the LAN, retrying: ${error instanceof Error ? error.message : String(error)}`);
      said = true;
      // The interface may not be up yet or the old run may still be closing the socket. Never change the port:
      // linked Inboxes have it saved and will come back as soon as it answers again.
      retry = setTimeout(() => {
        retry = null;
        start();
      }, 2_000);
      retry.unref?.();
    }
  };
  return {
    start,
    stop: () => {
      if (retry) clearTimeout(retry);
      retry = null;
      server?.stop(true);
      server = null;
    },
    configured: () => !!raw,
    address: () => server ? origin : null,
    sourceFor: (url: string) => server && address && accepts(new URL(url).hostname) ? address.hostname : null,
  };
}
