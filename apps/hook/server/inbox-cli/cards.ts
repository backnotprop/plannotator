/**
 * `plannotator inbox cards …`: the Board's cards, read as the window's Board shows them, only while the person has the
 * Board on (Settings → Capabilities); while it is off each command says so and reads nothing. Writes stay the agent
 * tool's `card` (`plannotator card`). Projects are named as in `projects`.
 */

import type { InboxCardWire } from "@plannotator/core/inbox-types";
import { type Command, type Ctx, type Ref, refuse } from "./commands";

/** A card as every command prints it (`--json`). */
export interface CardShape {
  id: string;
  title: string;
  column: string;
  project: string;
  threads: string[];
  prs: string[];
  /** The person's last words on it, and the agent's. */
  you: string | null;
  said: string | null;
  moved_at: string;
  computer: string | null;
}

async function cardsOf(ctx: Ctx<Ref>): Promise<CardShape[]> {
  const settings = await ctx.read("/api/inbox/settings?store=0");
  if (settings.status === 200 && (settings.body?.board as { on?: boolean } | undefined)?.on !== true) {
    refuse("board_off", `The Board is off, so nothing was read. Turn it on ('${ctx.self} inbox capability board on') only when the person asked for that, not to answer what is on it: tell them it is off; they turn it on in Settings → Capabilities.`);
  }
  const answer = await ctx.read("/api/inbox/cards?machines=1");
  if (answer.status !== 200 || !Array.isArray(answer.body?.cards)) refuse("inbox_unavailable", "Plannotator Inbox did not list its cards.");
  const project = (id: string) => ctx.listed.find((p) => p.folder.id === id)?.folder.name ?? id;
  return (answer.body!.cards as InboxCardWire[]).map((c) => ({
    id: c.id,
    title: c.title,
    column: c.column,
    project: project(c.project_id),
    threads: c.threads ?? [],
    prs: (c.prs ?? []).map((p) => p.ref),
    you: c.you ?? null,
    said: c.said ?? null,
    moved_at: c.moved_at,
    computer: c.machine ? (ctx.computers.find((m) => m.id === c.machine)?.name ?? c.machine) : null,
  }));
}

const lineOf = (c: CardShape) => `${c.id}  ${c.title.length > 60 ? `${c.title.slice(0, 59)}…` : c.title}  ${c.column}  (${c.project}${c.computer ? ` · ${c.computer}` : ""})`.slice(0, 159);

export const CARD_COMMANDS: readonly Command<Ref>[] = [
  {
    noun: "cards",
    verb: "list",
    args: "[--project <p>] [--column <c>] [--computer <c>]",
    refs: 0,
    flags: ["--project", "--column"],
    help: "The Board's cards by column, while the Board is on. To make, move, link, ship or drop one: plannotator card --help.",
    example: "list --project api --column doing",
    run: async (a, ctx) => {
      const project = a.flags.get("--project");
      const column = a.flags.get("--column");
      const all = (await cardsOf(ctx))
        .filter((c) => typeof project !== "string" || c.project.toLowerCase() === project.toLowerCase() || ctx.listed.some((p) => p.folder.id === project && p.folder.name === c.project))
        .filter((c) => typeof column !== "string" || c.column === column)
        .filter((c) => ctx.scope.length === ctx.computers.length || ctx.scope.some((m) => (m.self ? c.computer === null : m.name === c.computer)));
      const json = { cards: all, total: all.length };
      if (all.length === 0) return { text: "No cards.\n", json };
      return { text: `${all.length} ${all.length === 1 ? "card" : "cards"}:\n${all.map(lineOf).join("\n")}\n`, json };
    },
  },
  {
    noun: "cards",
    verb: "show",
    args: "<card>",
    refs: 0,
    words: "rest",
    help: "One card: its column, project, threads, PRs and the last words on it. <card> is its id (crd_…) or its exact title.",
    example: "show crd_01JZ…",
    check: (a) => (a.words.length === 0 ? "cards show takes a card: its id or exact title." : null),
    run: async (a, ctx) => {
      const asked = a.words.join(" ");
      const all = await cardsOf(ctx);
      const found = all.filter((c) => c.id === asked || c.title.toLowerCase() === asked.toLowerCase());
      if (found.length > 1) refuse("ambiguous", `${asked} names ${found.length} cards: ${found.map((c) => `${c.id} (${c.project}, ${c.column})`).join(", ")}. Use the id.`, "card");
      const c = found[0] ?? refuse("card_not_found", `No card ${asked}. Run '${ctx.self} inbox cards list' for the ids.`, "card");
      const text = [lineOf(c), ...(c.threads.length ? [`  Threads: ${c.threads.join(", ")}`] : []), ...(c.prs.length ? [`  PRs: ${c.prs.join(", ")}`] : []), ...(c.you ? [`  The person: ${c.you}`] : []), ...(c.said ? [`  The agent: ${c.said}`] : [])].join("\n");
      return { text: `${text}\n`, json: { card: c } };
    },
  },
];
