/**
 * The person's "When to use the cloud" rules (Settings → Cloud agents; inbox-cloud-accounts.ts), as the coordinator
 * reads them (Cloud agents plan, step 3). Nothing starts in the cloud yet: `instructions` says the rules and that
 * starts still run here, and a `start` that a rule would send to the cloud says which one.
 */
import { INBOX_CLOUD_AGENTS, type InboxCloudAgent, type InboxCloudProvider, type InboxCloudRules } from "@plannotator/core/inbox-cloud-accounts";

export interface CoordinatorCloud {
  linked: InboxCloudProvider[];
  rules: InboxCloudRules;
}

const NAME: Record<InboxCloudProvider, string> = { boat: "boat", conductor: "Conductor" };
const AGENT: Record<InboxCloudAgent, string> = { "claude-code": "Claude Code", codex: "Codex" };

/** The rules in words, for `instructions`; null while no service is linked. */
export function coordinatorCloudText(cloud: CoordinatorCloud | null): string | null {
  if (!cloud?.linked.length) return null;
  const { rules } = cloud;
  const when = ["when the person asks for it"];
  if (rules.long_work.on) when.push(`work you expect to take over ${rules.long_work.minutes === 60 ? "1 hour" : `${rules.long_work.minutes} min`}`);
  if (rules.busy.on) when.push(`more than ${rules.busy.agents} agents running on this computer`);
  if (rules.asleep.on) when.push("new work while this computer sleeps");
  const where = INBOX_CLOUD_AGENTS.map((agent) => {
    const place = rules.where[agent];
    return cloud.linked.includes(place) ? `${AGENT[agent]} on ${NAME[place]}` : `${AGENT[agent]} on ${NAME[place]} (not linked)`;
  });
  return `The person's cloud rules: start an agent in the cloud ${when.join(", ")}; ${where.join(", ")}. Cloud starts are not on yet, so every start still runs on this computer.`;
}

/** The rule that would send this start to the cloud now (more agents running here than the rule allows), or null. */
export function coordinatorCloudRule(cloud: CoordinatorCloud | null, agent: string, runningHere: number): { would: InboxCloudProvider; why: string } | null {
  if (!cloud?.rules.busy.on || !(INBOX_CLOUD_AGENTS as readonly string[]).includes(agent)) return null;
  const place = cloud.rules.where[agent as InboxCloudAgent];
  if (!cloud.linked.includes(place) || runningHere <= cloud.rules.busy.agents) return null;
  return { would: place, why: `more than ${cloud.rules.busy.agents} agents are running on this computer` };
}

export const coordinatorCloudRuleText = (rule: { would: InboxCloudProvider; why: string }) => ` A cloud rule would start this on ${NAME[rule.would]} (${rule.why}); cloud starts are not on yet, so it runs here.`;
