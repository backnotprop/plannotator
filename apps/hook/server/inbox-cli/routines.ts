/**
 * `plannotator inbox routines list|stop|restore`: the routines page's list, a run's Stop, and a deleted routine's
 * Restore (its Undo), on this computer or a linked one, only where routines are on. Making, changing, running and
 * deleting a routine stay the agent tool's `routine` (plannotator inbox call routine): its words do not change.
 */

import { backWords, baseOf, type Command, type Computer, type Ctx, localTime, plainName, refuse } from "./commands";

interface RoutineRow {
  id: string;
  name: string;
  state: string;
  schedule_words: string;
  next_run: string | null;
  running_since: string | null;
  project_name: string | null;
  machine?: string;
}

const ROUTINE = /^sch_[A-Za-z0-9_-]{1,80}$/;

async function routinesOf(ctx: Ctx<never>) {
  const answer = await ctx.read("/api/inbox/scheduled?machines=1");
  if (answer.status === 404 && answer.body?.code === "routines_off") refuse("routines_off", "Routines are off on this computer: the person turns them on in Settings → Capabilities.");
  if (answer.status !== 200 || !Array.isArray(answer.body?.scheduled)) refuse("inbox_unavailable", "Plannotator Inbox did not list its routines.");
  const computers = (answer.body!.computers ?? []) as { id: string; on: boolean; away: boolean }[];
  return { rows: answer.body!.scheduled as RoutineRow[], computers };
}

const computerOf = (ctx: Ctx<never>, machine: string | undefined): Computer => ctx.computers.find((c) => (machine ? c.id === machine : c.self)) ?? ctx.computers.find((c) => c.self)!;

const shapeOf = (r: RoutineRow, ctx: Ctx<never>) => {
  const c = computerOf(ctx, r.machine);
  return { id: r.id, name: r.name, state: r.state, schedule: r.schedule_words, next_run: r.next_run, running_since: r.running_since, project: r.project_name, computer: c.self ? null : c.name };
};

export const ROUTINE_COMMANDS: readonly Command<never>[] = [
  {
    noun: "routines",
    verb: "list",
    args: "[--computer <c>]",
    refs: 0,
    help: "The routines, as the routines page lists them, every linked computer's too: id, name, state, schedule, next run.",
    example: "list",
    run: async (_a, ctx) => {
      const { rows, computers } = await routinesOf(ctx);
      const routines = rows.map((r) => shapeOf(r, ctx)).filter((r) => ctx.scope.length === ctx.computers.length || ctx.scope.some((c) => (c.self ? r.computer === null : c.name === r.computer)));
      const away = computers.filter((c) => c.away).map((c) => plainName(computerOf(ctx, c.id).name ?? c.id));
      const off = [...computers.filter((c) => !c.on && !c.away).map((c) => `${plainName(computerOf(ctx, c.id).name ?? c.id)} has routines off`), ...(away.length ? [backWords(away, ctx.again).replace(/\.$/, "")] : [])];
      const lines = routines.map((r) => `${r.id}  ${plainName(r.name)}  ${r.state}${r.running_since ? ` since ${localTime(r.running_since)}` : ""}  ${plainName(r.schedule)}${r.next_run ? `, next ${localTime(r.next_run)}` : ""}${r.computer ? `  (${plainName(r.computer)})` : ""}`.slice(0, 200));
      return { text: `${routines.length ? lines.join("\n") : "No routines."}\n${off.length ? `${off.join(". ")}.\n` : ""}`, json: { routines, not_listed: off } };
    },
  },
  {
    noun: "routines",
    verb: "stop",
    args: "<routine>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "scheduled/(sch_[A-Za-z0-9_-]{1,80})/stop" },
    help: "Stop a routine's run under way, as its run's Stop does. The routine stays on; its next run comes at its time. There is no undo: a run stopped is not started again by itself.",
    example: "stop sch_01JZ…",
    check: (a) => (a.words.length ? null : "stop takes a routine: its id or exact name."),
    run: async (a, ctx) => {
      const asked = a.words.join(" ");
      const { rows } = await routinesOf(ctx);
      const found = rows.filter((r) => r.id === asked || r.name.toLowerCase() === asked.toLowerCase());
      if (found.length > 1) refuse("ambiguous", `${plainName(asked)} names ${found.length} routines: ${found.map((r) => r.id).join(", ")}. Use the id.`, "routine");
      const row = found[0] ?? refuse("routine_not_found", `No routine ${plainName(asked)}. Run '${ctx.self} inbox routines list'.`, "routine");
      if (row.state !== "running") return { text: `${plainName(row.name)} has no run under way. Nothing changed.\n`, json: { routine: shapeOf(row, ctx), changed: false }, undo: null };
      const computer = computerOf(ctx, row.machine);
      await ctx.postOn(computer, `${baseOf(computer)}/scheduled/${encodeURIComponent(row.id)}/stop`, {});
      return { text: `Stopped the run of ${plainName(row.name)}. It stays on; its next run comes at its time.\n`, json: { routine: { ...shapeOf(row, ctx), state: "on" } }, undo: null };
    },
  },
  {
    noun: "routines",
    verb: "restore",
    args: "<routine id> [--computer <c>]",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "scheduled/(sch_[A-Za-z0-9_-]{1,80})/restore" },
    help: "Bring back a deleted routine, as its Undo does, by the id its delete answered (sch_…); --computer for a linked computer's.",
    example: "restore sch_01JZ…",
    check: (a) => (a.words.length === 1 && ROUTINE.test(a.words[0]!) ? null : "restore takes the deleted routine's id (sch_…)."),
    run: async (a, ctx) => {
      const id = a.words[0]!;
      const computer = ctx.scope.length === 1 ? ctx.scope[0]! : ctx.computers.find((c) => c.self)!;
      const answer = await ctx.postOn(computer, `${baseOf(computer)}/scheduled/${encodeURIComponent(id)}/restore`, {});
      const row = answer.scheduled as RoutineRow | undefined;
      return { text: answer.held ? "" : `Brought back ${plainName(row?.name ?? id)} (${id}).\n`, json: { routine: row ? shapeOf({ ...row, machine: computer.self ? undefined : (computer.id ?? undefined) }, ctx) : { id } }, undo: null, subject: id };
    },
  },
];
