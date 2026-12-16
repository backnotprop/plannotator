/**
 * A rename a command sent with the name it saw (`was`; `plannotator inbox threads|projects rename`). Held for a linked
 * computer that was away, it lands later: a name given there since wins, and a name another project took meanwhile is
 * not doubled. Either is refused (409), so the held write settles as refused and the window's outbox notice says why,
 * as a held reply to a thread that moved on is. A rename without `was` (the window's Rename…) is unchanged.
 */
import { InboxError } from "@plannotator/shared/inbox/schema";

export function refuseRenameSince(body: Record<string, unknown>, current: string | null, what: string, taken?: (name: string) => { id: string; name: string } | null): void {
  if (!("was" in body) || (body.was !== null && typeof body.was !== "string")) return;
  if ((body.was ?? null) !== current) {
    throw new InboxError("renamed_since", `${what} was renamed${current ? ` to ${current}` : ""} after this rename was asked; that name stays. Nothing changed.`, { field: "name" });
  }
  const other = typeof body.name === "string" && taken ? taken(body.name.trim()) : null;
  if (other) throw new InboxError("name_taken", `${other.name} (${other.id}) has that name by now. Nothing changed.`, { field: "name" });
}
