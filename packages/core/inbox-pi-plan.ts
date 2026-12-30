/**
 * Whose limit a Pi session uses up (docs/agent-guides/inbox-accounts.md). Pi has no plan of its own and reports no
 * limits, so nothing here is a figure: a plan counted elsewhere on the page is named, never counted twice. From Pi's own
 * provider ids (its subscriptions and providers pages, 1.10.0).
 */
import type { InboxRunsOn } from "./inbox-types";

/** Plans a person signs in to from Pi, and those Pi connects to with a key of the plan's own. */
const SIGN_IN_PLANS = new Set(["openai", "google-ai-ultra", "kimi-coding", "meta", "xai"]);
const PLANS = /^(github-copilot|zai|zai-coding-cn|kimi-coding|qwen-token-plan(-individual)?(-cn)?|xiaomi-token-plan-(ams|sgp|cn))$/;
/** Paid as used; OpenRouter also signs in, to a balance. */
const PER_USE = new Set(["anthropic", "openai", "azure", "google", "google-vertex", "amazon-bedrock", "opencode", "openrouter", "vercel-ai-gateway", "cloudflare-workers-ai", "deepseek", "mistral", "groq", "cerebras", "xai", "meta", "huggingface", "fireworks", "together", "baseten", "minimax", "minimax-cn", "moonshotai", "moonshotai-cn", "xiaomi"]);

/** The row's name, and whose limit it is, as a sentence without its stop. */
export function piPlanWords({ provider, name, signed_in }: InboxRunsOn): { name: string; text: string } {
  if (provider === "openai-codex") return { name: "Codex", text: "Counts toward your Codex limits" };
  if (provider === "opencode-go") return { name: "OpenCode Go", text: "Counts toward your OpenCode Go limits" };
  // Pi warns of it itself: Anthropic bills a Claude login outside Claude Code per token.
  if (provider === "anthropic" && signed_in) return { name: "Claude login", text: "Billed as extra usage, not from your plan’s limits" };
  if (PLANS.test(provider) || (signed_in && SIGN_IN_PLANS.has(provider))) return { name: provider === "openai" ? "ChatGPT plan" : name, text: "Uses that plan, which doesn’t report its limits to Pi" };
  if (PER_USE.has(provider)) return { name: signed_in ? name : `${name} API key`, text: "Billed per use" };
  // A local model, or a provider the person set up: what it costs is not known.
  return { name, text: "No plan limits reported" };
}

export interface PiPlan {
  name: string;
  text: string;
  /** Pi sessions on it now. */
  agents: number;
}

/** One entry per plan or provider these Pi sessions run on, the busiest first. */
export function piPlansOf(runs: readonly InboxRunsOn[]): PiPlan[] {
  const plans = new Map<string, PiPlan>();
  for (const run of runs) {
    const words = piPlanWords(run);
    const held = plans.get(words.name);
    if (held) held.agents += 1;
    else plans.set(words.name, { ...words, agents: 1 });
  }
  return [...plans.values()].sort((a, b) => b.agents - a.agents || a.name.localeCompare(b.name));
}
