/**
 * Swarm off: off by default for a new install and for an existing user after the update, with nothing of it offered
 * while it is off but its switch. No Inbox runs. What regresses: Swarm on for someone who never turned it on (an empty
 * config, an older config that has other experimental switches, a linked computer's set without it); the `/swarm`
 * skill in the catalog or in a message's skills block while it is off; Swarm missing from the capabilities an agent
 * turns, or the off refusal not saying how to turn it on. The routes' refusals are inbox-swarm-route.test.ts's; the
 * command's, inbox-swarm-command.test.ts's.
 */
import { expect, test } from "bun:test";
import { resolveExperimental, type PlannotatorConfig } from "@plannotator/shared/config";
import { SWARM_SKILL } from "@plannotator/core/swarm-skill";
import { INBOX_CAPABILITY_AGENT_IDS } from "@plannotator/core/inbox-types";
import { SWARM_WORDS } from "@plannotator/shared/inbox/swarm";
import { inboxSkillEntries, inboxSkillsBlockFor } from "./inbox-skills";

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

test("off, the refusal names the capability an agent turns it on with", () => {
  expect(INBOX_CAPABILITY_AGENT_IDS as readonly string[]).toContain("swarm");
  expect(SWARM_WORDS.off).toContain("plannotator inbox capability swarm on");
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
