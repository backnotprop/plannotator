export function freeLoopbackPort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null) });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}

export function metricsArgs(port: number): string[] {
  return ["--metrics", `127.0.0.1:${port}`];
}

export async function readyConnections(port: number): Promise<number | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/ready`, { signal: AbortSignal.timeout(2_000) });
    const body = (await response.json().catch(() => null)) as { readyConnections?: unknown } | null;
    return typeof body?.readyConnections === "number" ? body.readyConnections : null;
  } catch {
    return null;
  }
}

/** A tool's output line for a log: a long token-like run, or a token in gh's or GitLab's own shape, out; at most 300 characters. */
export function cleanLogLine(line: string): string {
  return line
    .replace(/[A-Za-z0-9_+/=-]{40,}/g, "[redacted]")
    .replace(/\b(?:gh[pousr]_|github_pat_|glpat-|gldt-|glrt-|glptt-)[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\bBearer\s+\S{8,}/gi, "Bearer [redacted]")
    .trim()
    .slice(0, 300);
}

export const REGISTERED_LINE = /Registered tunnel connection\b.*?\bconnIndex=(\d+)/;
