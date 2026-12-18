/**
 * The approval record's read (docs/agent-guides/inbox-approvals.md): `GET /api/inbox/approvals`. Each computer answers
 * for its own threads; `?machines=1` joins them, and what overrides what is settled over the joined list. A linked
 * computer that is away or too old is named: its yeses are not in the answer, and a check must say so.
 */
import { INBOX_APPROVAL_HOWS, settleApprovals, type InboxApproval } from "@plannotator/core/inbox-approvals";
import { isInboxId } from "@plannotator/core/inbox-types";
import { FAR_READ_MAX_BYTES, readCapped } from "./inbox-far-read-cap";
import type { DecisionsPeer } from "./inbox-decisions-merged";

export const APPROVALS_MARK = "approvals";
const WAIT_MS = 8_000;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown) => Array.isArray(value) && value.every((v) => typeof v === "string");

/** A far computer's entries, picked by shape: what does not read as one is left out. */
export function farApprovalsOf(machine: string, body: unknown): InboxApproval[] {
  const list = isObject(body) && Array.isArray(body.entries) ? (body.entries as unknown[]) : [];
  return list.flatMap((entry) => {
    const e = entry as InboxApproval;
    const ok = isObject(entry) && typeof e.id === "string" && isInboxId("msg", e.id.split("/")[0]!) && typeof e.subject === "string" && (INBOX_APPROVAL_HOWS as readonly unknown[]).includes(e.how)
      && Number.isFinite(Date.parse(e.at)) && typeof e.title === "string" && Array.isArray(e.pictures) && strings(e.pulls) && strings(e.commits) && strings(e.screens) && strings(e.replaces)
      && isObject(e.thread) && isObject(e.project);
    return ok ? [{ ...e, machine }] : [];
  });
}

/** `missing`: linked computers whose entries are not here, each with why. */
export async function readApprovals(own: readonly InboxApproval[], peers: Iterable<DecisionsPeer>): Promise<{ entries: InboxApproval[]; missing: { machine: string; why: "away" | "older" }[] }> {
  const missing: { machine: string; why: "away" | "older" }[] = [];
  const far = await Promise.all([...peers].map(async (peer) => {
    if (peer.state !== "online") return (missing.push({ machine: peer.id, why: "away" }), []);
    if (!peer.list?.marks.includes(APPROVALS_MARK)) return (missing.push({ machine: peer.id, why: "older" }), []);
    try {
      const response = await peer.request("approvals", "", { method: "GET", headers: {}, timeoutMs: WAIT_MS, signal: AbortSignal.timeout(WAIT_MS) });
      const text = response.ok ? await readCapped(response, FAR_READ_MAX_BYTES) : null;
      if (text === null) throw new Error("no answer");
      return farApprovalsOf(peer.id, JSON.parse(text));
    } catch {
      missing.push({ machine: peer.id, why: "away" });
      return [];
    }
  }));
  return { entries: settleApprovals([...own, ...far.flat()]), missing };
}
