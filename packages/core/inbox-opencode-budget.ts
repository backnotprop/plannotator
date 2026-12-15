/** An OpenCode Console budget in a person's words: the Usage page, Settings → Agents and a coordinator's `usage`. */
import type { InboxOpenCodeBudget } from "./inbox-types";

const dollars = (amount: number): string => `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;

/** "Workspace budget", "Your budget for Anthropic, OpenAI", "Workspace budget, each model". */
export function openCodeBudgetName({ shared, covers, per_model }: InboxOpenCodeBudget): string {
  return `${shared ? "Workspace" : "Your"} budget${covers ? ` for ${covers}` : ""}${per_model ? ", each model" : ""}`;
}

/** "$32 of $50"; per model, OpenCode gives the spend on the one used most. */
export function openCodeBudgetSpend({ spent, limit, per_model }: InboxOpenCodeBudget): string {
  return `${dollars(spent)} of ${dollars(limit)}${per_model ? " on the most used model" : ""}`;
}

/** Of 100. A budget of nothing is reached. */
export const openCodeBudgetPercent = ({ spent, limit }: InboxOpenCodeBudget): number => (limit > 0 ? Math.max(0, Math.min(100, (spent / limit) * 100)) : 100);
