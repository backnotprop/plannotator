/** New thread's "Claude cloud" (`to.launch.start_in: "claude-cloud"`): a cloud session for a project, through a pairing. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { INBOX_CLOUD_HOSTS } from "@plannotator/core/inbox-cloud";
import { INBOX_START_IN_CLAUDE_CLOUD, type InboxComposeClaudeCloud, type InboxMessage, type InboxProject } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxCloudAgents } from "./inbox-cloud-agents";
import type { InboxCloudSessionWakers } from "./inbox-cloud-session-wakers";
import type { InboxCloudRepos } from "./inbox-cloud-repos";
import type { InboxLaunch } from "./inbox-launch";

const HOST = INBOX_CLOUD_HOSTS["claude-environment"];
const refuse = (field: string, message: string): never => {
  throw new InboxError("validation_error", `${message} Nothing was sent.`, { field: `to.launch.${field}` });
};

export function createInboxCloudStart(options: { agents: InboxCloudAgents; wakers: InboxCloudSessionWakers; launch: Pick<InboxLaunch, "projectFolder">; repos: Pick<InboxCloudRepos, "folderOf"> }) {
  const { agents, launch } = options;
  const waker = options.wakers["claude-code"];

  return {
    block: (): InboxComposeClaudeCloud | undefined => {
      if (!waker?.start) return undefined;
      const blocked = waker.blocked();
      return { agents: ["claude-code"], ready: blocked === null, ...(blocked ? { blocked } : {}), pairings: agents.environments() };
    },

    /** Null: not a Claude cloud start. Every check of it, before anything is written. */
    async target(to: unknown): Promise<{ to: { host: string; session: string }; project: InboxProject; root: string; trust: Awaited<ReturnType<InboxLaunch["projectFolder"]>>["trust"] } | null> {
      const asked = to && typeof to === "object" && "launch" in to ? (to.launch as Record<string, unknown> | null) : null;
      if (!asked || typeof asked !== "object" || asked.start_in !== INBOX_START_IN_CLAUDE_CLOUD) return null;
      if (asked.agent !== "claude-code") refuse("start_in", "Claude cloud runs Claude Code only.");
      const blocked = waker?.start ? waker.blocked() : "This computer can't start Claude cloud sessions";
      if (blocked !== null) refuse("start_in", `${blocked}.`);
      for (const field of ["model", "effort", "primary_agent", "place", "also"]) if (asked[field] !== undefined) refuse(field, `Claude cloud takes no ${field}.`);
      if (typeof asked.project_id !== "string") refuse("project_id", "Claude cloud starts in a project's folder.");
      const pairings = agents.environments();
      const pairing = asked.pairing === undefined && pairings.length === 1 ? pairings[0] : pairings.find((one) => one.session === asked.pairing);
      if (!pairing) return refuse("pairing", pairings.length === 0 ? "Set up Claude cloud first." : asked.pairing === undefined ? "Pick which Claude cloud environment." : "That Claude cloud pairing was removed.");
      const { project, trust } = await launch.projectFolder("claude-code", asked);
      if (!existsSync(join(project.root, ".git"))) refuse("project_id", "Claude cloud needs a git checkout, and this project's folder is not one.");
      if (asked.checkout !== undefined && typeof asked.checkout !== "string") refuse("checkout", "Pick the branch again.");
      const root = await options.repos.folderOf(project, (asked.checkout as string | undefined) ?? null);
      if (!root) return refuse("checkout", "That branch isn't checked out there any more. Pick the branch again.");
      return { to: { host: HOST, session: pairing.session }, project, root, trust };
    },

    /** The session a just written thread starts, kept before its wake looks. */
    reserve(message: InboxMessage, root: string, project: InboxProject): void {
      const pairing = message.to ? agents.agent(message.to.session) : null;
      if (pairing) agents.reserve(pairing, message.thread_id, root, root !== project.root);
    },

    /** The agent id of the session a thread's first message started, or is starting. */
    sessionOf: (message: InboxMessage): string | null => {
      if (message.to?.host !== HOST) return null;
      const started = agents.startedOf(message.to.session, message.thread_id);
      return started?.session ?? (agents.agent(message.to.session)?.parent ? message.to.session : null);
    },
  };
}

export type InboxCloudStart = ReturnType<typeof createInboxCloudStart>;
