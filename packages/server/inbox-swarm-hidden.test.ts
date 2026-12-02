/**
 * Swarm ships hidden: experimental, off by default for a new install and for an existing user after the update, with
 * nothing of it offered while it is off. No Inbox runs. What regresses: Swarm on for someone who never turned it on
 * (an empty config, an older config that has other experimental switches, a linked computer's set without it); the
 * `/swarm` skill in the catalog or in a message's skills block while it is off; Swarm offered to agents as a
 * capability. The routes' refusals are inbox-swarm-route.test.ts's; the command's, inbox-swarm-command.test.ts's.
 */
import { expect, test } from "bun:test";
import { resolveExperimental, type PlannotatorConfig } from "@plannotator/shared/config";
import { SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { INBOX_CAPABILITY_AGENT_IDS } from "@plannotator/core/inbox-types";
import { INBOX_AGENT_ROUTE } from "@plannotator/shared/inbox/agent-pairing";
import type { InboxError } from "@plannotator/shared/inbox/schema";
import { inboxSkillEntries, inboxSkillsBlockFor } from "./inbox-skills";
import { inboxAgentRouteAction } from "./inbox-agent-routes";

const NO_ENV = {} as NodeJS.ProcessEnv;

test("off by default: a new install, an existing user's config from before Swarm, and a config with Grid on", () => {
  const configs: PlannotatorConfig[] = [{}, { experimental: {} }, { experimental: { grid: true } }, { experimental: { decisionMode: true, grid: false } }, { inboxDecisionMode: true, inboxBoard: true } as PlannotatorConfig];
  for (const config of configs) expect([config, resolveExperimental(config, "swarm", NO_ENV)]).toEqual([config, false]);
  // Grid's env name does not turn Swarm on, and only the person's own `experimental.swarm` or the env var does.
  expect(resolveExperimental({}, "swarm", { PLANNOTATOR_EXPERIMENTAL: "grid" } as NodeJS.ProcessEnv)).toBe(false);
  expect(resolveExperimental({ experimental: { swarm: true } }, "swarm", NO_ENV)).toBe(true);
  expect(resolveExperimental({}, "swarm", { PLANNOTATOR_EXPERIMENTAL: "swarm" } as NodeJS.ProcessEnv)).toBe(true);
  expect(resolveExperimental({ experimental: { swarm: true } }, "swarm", { PLANNOTATOR_EXPERIMENTAL: "-swarm" } as NodeJS.ProcessEnv)).toBe(false);
});

test("agents are never offered Swarm as a capability to list or turn", () => {
  expect(INBOX_CAPABILITY_AGENT_IDS as readonly string[]).not.toContain("swarm");
});

test("off, `/swarm` is in no skill catalog and a message naming it carries no Swarm text; on, it is", () => {
  const none = () => [];
  const off = { codeReview: true, routines: true, diagrams: true, swarm: false };
  expect(inboxSkillEntries(off, none).map((entry) => entry.name)).not.toContain(SWARM_SKILL.name);
  expect(inboxSkillsBlockFor([SWARM_SKILL.name], off, { discovered: none, read: () => null })).not.toContain(SWARM_SKILL.body);
  const on = { ...off, swarm: true };
  expect(inboxSkillEntries(on, none).map((entry) => entry.name)).toContain(SWARM_SKILL.name);
  expect(inboxSkillsBlockFor([SWARM_SKILL.name], on, { discovered: none, read: () => null })).toContain(SWARM_SKILL.body);
});

test("a paired cloud agent's `route`: off, the swarm request is refused like any other and the refusal never names swarm; on, as before", async () => {
  const asked: string[] = [];
  const handle = async (req: Request) => (asked.push(new URL(req.url).pathname), Response.json({ ok: true }));
  const by = { host: "claude-cloud", session: "s1" };
  const swarm = { method: "POST", path: "/api/inbox/swarm", body: { action: "status" } };
  const wrong = { method: "GET", path: "/api/inbox/nowhere" };
  const offWords = "validation_error: method, path: one of the requests plannotator inbox rows, projects, icon, capability, canvas and export-decisions make.";
  const refusal = (call: Promise<unknown>) => call.then(() => "answered", (error: InboxError) => `${error.code}: ${error.message}`);
  for (const args of [swarm, wrong]) expect(await refusal(inboxAgentRouteAction(handle, by, INBOX_AGENT_ROUTE, args))).toBe(offWords);
  for (const args of [swarm, wrong]) expect(await refusal(inboxAgentRouteAction(handle, by, INBOX_AGENT_ROUTE, args, false))).toBe(offWords);
  expect(asked).toEqual([]);
  expect(await refusal(inboxAgentRouteAction(handle, by, INBOX_AGENT_ROUTE, wrong, true))).toBe(
    "validation_error: method, path: one of the requests plannotator inbox rows, projects, icon, capability, canvas, swarm and export-decisions make.",
  );
  expect(await refusal(inboxAgentRouteAction(handle, by, INBOX_AGENT_ROUTE, swarm, true))).toBe("answered");
  expect(asked).toEqual(["/api/inbox/swarm"]);
});
