/**
 * LEGACY SWARM COMPAT (squad-legacy.ts): Squad was called Swarm, and a trial build may have saved data under the old
 * names. What this catches: a trial swarm that stops working as a squad (its record, its plan card, its root's skill,
 * the saved switch or tip, PLANNOTATOR_EXPERIMENTAL=swarm), or an old file that gets written, rewritten or deleted.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { composeInboxSkillsBlock } from "@plannotator/core/inbox-skills-compose";
import { INBOX_REPLY_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import { parseExperimentalEnv, savedExperimental, type PlannotatorConfig } from "../config";
import { InboxStore } from "./store";
import { inboxMessageStartsSquad } from "./squad-start";
import { legacySwarmTip } from "./squad-legacy";
import { joinSquad, proposeSquad, startSquad, type SquadCaller } from "./squad";

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const PERSON: InboxAuthor = { kind: "person" };
const CLAUDE: SquadCaller = { session: "ses_claude", host: "claude-code", name: "Claude Code" };
const CODEX: SquadCaller = { session: "ses_codex", host: "codex", name: "Codex" };

/** A trial build's skills block: the same block, naming the old skill `swarm`. */
const swarmBlock = () =>
  composeInboxSkillsBlock([{ name: "swarm", root: "plannotator", humanOnly: true }], new Map([["swarm", { content: "Swarm. The person wants this done as a swarm.", truncated: false, dir: "", path: "" }]]), INBOX_REPLY_SKILL_AUDIENCE);

test("a trial build's swarm.jsonl and swarm_plan read as a squad and its plan card; the old file is never written", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-squad-legacy-"));
  roots.push(dir);
  const open = () => InboxStore.open(dir, { now: () => new Date() });
  const store = open();
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.sendMessage({ project_id: project.id, author: PERSON, body: "Per-berth pricing.", subject: "Per-berth pricing" }).message.id;
  startSquad(store, thread);
  joinSquad(store, thread, CLAUDE);
  const { plan } = proposeSquad(store, thread, CLAUDE, "- Claude Code: the price endpoint");
  // Make the folder what a trial build left: the squad's lines in swarm.jsonl under kind "swarm", the plan as swarm_plan.
  const projectDir = join(dir, "inbox", "projects", project.key);
  const squadFile = join(projectDir, "squad.jsonl");
  const legacyFile = join(projectDir, "swarm.jsonl");
  const old = readFileSync(squadFile, "utf8").replaceAll('"kind":"squad"', '"kind":"swarm"');
  writeFileSync(legacyFile, old);
  rmSync(squadFile);
  const messagesFile = join(projectDir, "messages.jsonl");
  writeFileSync(messagesFile, readFileSync(messagesFile, "utf8").replaceAll('"squad_plan":true', '"swarm_plan":true'));
  expect(readFileSync(messagesFile, "utf8")).toContain('"swarm_plan":true');

  const again = open();
  expect(again.squadOf(thread)?.members.map((m) => m.name)).toEqual(["Claude Code"]);
  const card = again.message(plan.message_id);
  expect(card?.squad_plan).toBe(true);
  expect(Object.hasOwn(card as object, "swarm_plan")).toBe(false);

  // A new write goes to squad.jsonl; the old file is untouched, and both read together.
  joinSquad(again, thread, CODEX);
  expect(readFileSync(legacyFile, "utf8")).toBe(old);
  expect(readFileSync(squadFile, "utf8")).toContain('"kind":"squad"');
  expect(open().squadOf(thread)?.members.map((m) => m.name).sort()).toEqual(["Claude Code", "Codex"]);
});

test("a trial root that names the skill swarm still starts its squad", () => {
  const body = `Per-berth pricing. /swarm\n\n${swarmBlock()}`;
  expect(body).toContain("swarm");
  expect(inboxMessageStartsSquad({ author: PERSON, body, thread_id: "msg_1" })).toBe(true);
  expect(inboxMessageStartsSquad({ author: PERSON, body: "Per-berth pricing.", thread_id: "msg_1" })).toBe(false);
});

test("the saved switch experimental.swarm and PLANNOTATOR_EXPERIMENTAL=swarm still decide Squad; the new name wins", () => {
  const config = (experimental: Record<string, boolean>) => ({ experimental }) as unknown as PlannotatorConfig;
  expect(savedExperimental(config({ swarm: true }), "squad")).toBe(true);
  expect(savedExperimental(config({ swarm: true, squad: false }), "squad")).toBe(false);
  expect(savedExperimental(config({ swarm: true }), "grid")).toBeUndefined();
  expect(parseExperimentalEnv("squad", { PLANNOTATOR_EXPERIMENTAL: "swarm" })).toBe(true);
  expect(parseExperimentalEnv("squad", { PLANNOTATOR_EXPERIMENTAL: "grid,-swarm" })).toBe(false);
  expect(parseExperimentalEnv("grid", { PLANNOTATOR_EXPERIMENTAL: "swarm" })).toBeUndefined();
});

test("a tip a trial build stamped as swarm_tip counts as shown; a squad_tip stamp wins", () => {
  expect(legacySwarmTip({ swarm_tip: { shownAt: "2026-11-25T10:00:00Z" } })).toEqual({ shownAt: "2026-11-25T10:00:00Z" });
  expect(legacySwarmTip({ squad_tip: { shownAt: "b" }, swarm_tip: { shownAt: "a" } })).toEqual({ shownAt: "b" });
  expect(legacySwarmTip(undefined)).toBeUndefined();
});
