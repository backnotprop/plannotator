/**
 * What the coordinator is told of the person's cloud rules. What regresses: rules said while nothing is linked, a rule
 * that is off said anyway, a start sent to the cloud below the person's number or to a service that is not linked.
 */
import { expect, test } from "bun:test";
import { INBOX_CLOUD_RULES_DEFAULT } from "@plannotator/core/inbox-cloud-accounts";
import { coordinatorCloudRule, coordinatorCloudText } from "./inbox-coordinator-cloud";

const rules = structuredClone(INBOX_CLOUD_RULES_DEFAULT);

test("the rules are said only once a service is linked, without the ones the person turned off", () => {
  expect(coordinatorCloudText(null)).toBeNull();
  expect(coordinatorCloudText({ linked: [], rules })).toBeNull();
  const text = coordinatorCloudText({ linked: ["boat"], rules: { ...rules, asleep: { on: false }, where: { "claude-code": "boat", codex: "conductor" } } })!;
  expect(text).toContain("work you expect to take over 30 min");
  expect(text).toContain("more than 4 agents running on this computer");
  expect(text).not.toContain("sleeps");
  expect(text).toContain("Codex on Conductor (not linked)");
  expect(text).toContain("every start still runs on this computer");
});

test("a start is named for the cloud only above the person's number, for a linked service, with the rule on", () => {
  const cloud = { linked: ["boat" as const], rules };
  expect(coordinatorCloudRule(cloud, "claude-code", 4)).toBeNull();
  expect(coordinatorCloudRule(cloud, "claude-code", 5)).toEqual({ would: "boat", why: "more than 4 agents are running on this computer" });
  expect(coordinatorCloudRule(cloud, "pi", 9)).toBeNull();
  expect(coordinatorCloudRule({ linked: ["conductor"], rules }, "codex", 9)).toBeNull();
  expect(coordinatorCloudRule({ linked: ["boat"], rules: { ...rules, busy: { on: false, agents: 4 } } }, "codex", 9)).toBeNull();
});
