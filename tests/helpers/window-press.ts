/**
 * A POST as the person's press in the Inbox window (`isWindowRequest`, packages/server/inbox-cross-site.ts): the page's
 * Origin, which a browser adds to every POST, and the page session, which the window adds once its first list read
 * lands. A test that posts as the person sends these; without them a call to a command's route is an agent's.
 * `base`: the Inbox's own origin, e.g. `http://127.0.0.1:4000` (its Host too, for a Request handed to a route directly).
 */
export function windowPress(base: string, serverSession: string, body: Record<string, unknown> = {}): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json", Host: new URL(base).host, Origin: new URL(base).origin }, body: JSON.stringify({ serverSession, ...body }) };
}

/** What a browser page's `evaluate` takes: the page the Inbox window is open in. */
type InPage = { evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> };

/** The same press from the page the Inbox window is open in: its browser adds the Origin, this adds the page session. */
export function windowPressInPage(page: InPage, path: string, body: Record<string, unknown>): Promise<{ status: number; text: string }> {
  return page.evaluate(
    async ({ to, change }) => {
      const { serverSession } = (await (await fetch("/api/inbox/health")).json()) as { serverSession: string };
      const res = await fetch(to, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession, ...change }) });
      return { status: res.status, text: await res.text() };
    },
    { to: path, change: body },
  );
}
