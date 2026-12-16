/** Every noun's commands and how its things are read and named: what the runner (run.ts) and the help (help.ts) read. */

import { type Command, type Kind, PROJECT_COMMANDS, PROJECTS_KIND } from "./commands";
import { THREAD_COMMANDS, THREADS_KIND } from "./threads";

// Each noun's rows are typed by their own kind; the runner pairs a command with its noun's kind.
export const COMMANDS = [...PROJECT_COMMANDS, ...THREAD_COMMANDS] as unknown as readonly Command<unknown>[];

export const KINDS = { projects: PROJECTS_KIND, threads: THREADS_KIND } as unknown as Readonly<Record<string, Kind<unknown>>>;

export const NOUNS = Object.keys(KINDS);
