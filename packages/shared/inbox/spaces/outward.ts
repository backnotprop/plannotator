/**
 * What agents read, in hosted Spaces' outward names: the store keeps the stored names (`plan.*`, `step.updated`,
 * `stepId`), and the agent tools rename them on the way out as hosted's MCP does (`space.*`, `item.updated`,
 * `itemId`; a comment anchored on `plan`/`step` reads `space`/`item`; the reasons `*_step`/`steps_open` read
 * `*_item`/`items_open`). The window's routes return the stored names, which the contract's types describe.
 */
import type { Recorded } from "@plannotator/contract/events";

const TYPES: Record<string, string> = {
  "plan.created": "space.created",
  "plan.sent_back": "space.sent_back",
  "plan.started": "space.started",
  "plan.handed": "space.handed",
  "plan.edited": "space.edited",
  "plan.done": "space.done",
  "step.updated": "item.updated",
};

const REASONS: Record<string, string> = { duplicate_step: "duplicate_item", unknown_step: "unknown_item", steps_open: "items_open" };

export function outwardReason(reason: string): string {
  return REASONS[reason] ?? reason;
}

function rename(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(rename);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === "stepId") out.itemId = inner;
    else if (key === "type" && typeof inner === "string") out.type = TYPES[inner] ?? inner;
    else if (key === "kind" && (inner === "plan" || inner === "step") && isAnchor(value)) out.kind = inner === "plan" ? "space" : "item";
    else out[key] = rename(inner);
  }
  return out;
}

/** A comment anchor (`{kind: "plan"}` or `{kind: "step", stepId}`), not a space's `kind`. */
function isAnchor(value: object): boolean {
  const keys = Object.keys(value);
  return keys.length === 1 || (keys.length === 2 && keys.includes("stepId"));
}

export function outwardEvent(recorded: Recorded): unknown {
  return rename(recorded);
}
