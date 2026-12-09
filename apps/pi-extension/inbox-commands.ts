/**
 * The Pi commands this session offers in the Inbox's `/` list (INBOX_COMMANDS_POLL_FIELD), chosen by a survey of Pi 1.8.0:
 * `getCommands()` lists extension, prompt and skill entries (skills as `skill:<name>`) and no built-ins, and
 * `sendUserMessage` doesn't return a value. Pi can't report a command's output. It offers only skills, all as `skill`.
 */
import { BUNDLED_DIAGRAM_SKILL_PATH, BUNDLED_SKILL_PATH } from "./bundled-skill.ts";
import type { InboxAgentCommand } from "./generated/inbox/connection.ts";

const SKILL_PREFIX = "skill:";
const BUNDLED_PATHS: ReadonlySet<string> = new Set([BUNDLED_SKILL_PATH, BUNDLED_DIAGRAM_SKILL_PATH]);

interface ListedCommand {
	name?: unknown;
	description?: unknown;
	source?: unknown;
	sourceInfo?: { path?: unknown };
}

/** The skills `getCommands()` gave, by the name the model knows them by. The bundled skills are user-invoked only, so they are left out. */
export function piAgentCommands(listed: unknown): InboxAgentCommand[] {
	if (!Array.isArray(listed)) return [];
	const out: InboxAgentCommand[] = [];
	for (const entry of listed as ListedCommand[]) {
		if (!entry || entry.source !== "skill" || typeof entry.name !== "string" || !entry.name.startsWith(SKILL_PREFIX)) continue;
		if (typeof entry.sourceInfo?.path === "string" && BUNDLED_PATHS.has(entry.sourceInfo.path)) continue;
		out.push({
			name: entry.name.slice(SKILL_PREFIX.length),
			description: typeof entry.description === "string" ? entry.description : "",
			kind: "skill",
		});
	}
	return out;
}
