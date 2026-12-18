/** Every noun's commands and how its things are read and named: what the runner (run.ts) and the help (help.ts) read. */

import { AGENT_MARK_COMMANDS } from "./agent-marks";
import { AGENT_COMMANDS, AGENTS_KIND } from "./agents";
import { CARD_EDIT_COMMANDS, INITIATIVE_COMMANDS } from "./board";
import { CLOUD_COMMANDS } from "./cloud";
import { ARTIFACT_COMMANDS, DECIDED_COMMANDS, FILE_ATTACH_COMMANDS, STORAGE_COMMANDS } from "./files-more";
import { ARTIFACT_MARK_COMMANDS } from "./artifact-marks";
import { MESSAGE_COMMANDS } from "./messages";
import { ROUTINE_COMMANDS } from "./routines";
import { PROJECT_MARK_COMMANDS } from "./project-marks";
import { CARD_COMMANDS } from "./cards";
import { FILE_COMMANDS } from "./files";
import { MACHINE_COMMANDS, PHONE_COMMANDS } from "./machines";
import { TAG_COMMANDS } from "./tags";
import { PULL_COMMANDS } from "./pulls";
import { PR_READ_COMMANDS } from "./prs";
import { NOTHING_KIND, RULE_COMMANDS } from "./rules";
import { SETTING_COMMANDS } from "./settings";
import { type Command, type Kind, PROJECT_COMMANDS, PROJECTS_KIND } from "./commands";
import { PLAN_COMMANDS, QUESTION_COMMANDS, TARGETS_KIND } from "./questions";
import { SUBAGENT_COMMANDS, SUBAGENTS_KIND } from "./subagents";
import { THREAD_COMMANDS, THREADS_KIND } from "./threads";
import { THREAD_MORE_COMMANDS } from "./threads-more";

// Each noun's rows are typed by their own kind; the runner pairs a command with its noun's kind.
export const COMMANDS = [...PROJECT_COMMANDS, ...PROJECT_MARK_COMMANDS, ...THREAD_COMMANDS, ...THREAD_MORE_COMMANDS, ...MESSAGE_COMMANDS, ...QUESTION_COMMANDS, ...PLAN_COMMANDS, ...AGENT_COMMANDS, ...AGENT_MARK_COMMANDS, ...SUBAGENT_COMMANDS, ...PULL_COMMANDS, ...PR_READ_COMMANDS, ...CARD_COMMANDS, ...CARD_EDIT_COMMANDS, ...INITIATIVE_COMMANDS, ...ROUTINE_COMMANDS, ...RULE_COMMANDS, ...SETTING_COMMANDS, ...FILE_COMMANDS, ...FILE_ATTACH_COMMANDS, ...ARTIFACT_COMMANDS, ...ARTIFACT_MARK_COMMANDS, ...STORAGE_COMMANDS, ...DECIDED_COMMANDS, ...CLOUD_COMMANDS, ...MACHINE_COMMANDS, ...PHONE_COMMANDS, ...TAG_COMMANDS] as unknown as readonly Command<unknown>[];

export const KINDS = { projects: PROJECTS_KIND, threads: THREADS_KIND, messages: THREADS_KIND, questions: TARGETS_KIND, plans: TARGETS_KIND, agents: AGENTS_KIND, subagents: SUBAGENTS_KIND, pulls: THREADS_KIND, cards: PROJECTS_KIND, initiatives: NOTHING_KIND, routines: NOTHING_KIND, rules: NOTHING_KIND, settings: NOTHING_KIND, files: THREADS_KIND, artifacts: NOTHING_KIND, storage: NOTHING_KIND, decided: NOTHING_KIND, "cloud-agents": THREADS_KIND, machines: NOTHING_KIND, phones: NOTHING_KIND, tags: NOTHING_KIND } as unknown as Readonly<Record<string, Kind<unknown>>>;

export const NOUNS = Object.keys(KINDS);
