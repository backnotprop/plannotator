/**
 * `plannotator inbox cards edit` and `initiatives list|create|rename|restore`: the opened card's title and notes, and
 * the Board's initiatives (the tags its Tags dialog shows), only while the person has the Board on. Each change is
 * recorded as the agent's, never the person's; a linked computer's card goes through the window's forward.
 */

import type { InboxCardWire } from "@plannotator/core/inbox-types";
import { baseOf, type Command, type Computer, type Ctx, plainName, refuse, shellWord } from "./commands";

async function boardOn(ctx: Ctx<never>): Promise<void> {
  const settings = await ctx.read("/api/inbox/settings?store=0");
  if (settings.status === 200 && (settings.body?.board as { on?: boolean } | undefined)?.on !== true) {
    refuse("board_off", "The Board is off, so nothing changed. The person turns it on in Settings → Capabilities; tell them it is off.");
  }
}

const computerOf = (ctx: Ctx<never>, machine: string | undefined): Computer => ctx.computers.find((c) => (machine ? c.id === machine : c.self)) ?? ctx.computers.find((c) => c.self)!;

export const CARD_EDIT_COMMANDS: readonly Command<never>[] = [
  {
    noun: "cards",
    verb: "edit",
    args: "<card> [--title <title>] [--notes <notes> | --clear-notes]",
    refs: 0,
    words: "rest",
    flags: ["--title", "--notes"],
    switches: ["--clear-notes"],
    route: { method: "POST", path: "cards/(crd_[^/]+)" },
    help: "Change a card's title or notes, as the opened card does. <card> is its id (crd_…). Prints the title and notes before, as its undo.",
    example: 'edit crd_01JZ… --title "Ship the retry queue"',
    check: (a) =>
      a.words.length !== 1 ? "edit takes one card: its id (crd_…)." : !a.flags.has("--title") && !a.flags.has("--notes") && !a.flags.has("--clear-notes") ? "edit takes --title, --notes or --clear-notes." : a.flags.has("--notes") && a.flags.has("--clear-notes") ? "edit takes --notes or --clear-notes, not both." : null,
    run: async (a, ctx) => {
      await boardOn(ctx);
      const answer = await ctx.read("/api/inbox/cards?machines=1");
      const cards = (Array.isArray(answer.body?.cards) ? answer.body!.cards : []) as InboxCardWire[];
      const id = a.words[0]!;
      const card = cards.find((c) => c.id === id) ?? refuse("card_not_found", `No card ${plainName(id)}. Run '${ctx.self} inbox cards list' for the ids.`, "card");
      const title = a.flags.get("--title");
      const notes = a.flags.has("--clear-notes") ? null : a.flags.get("--notes");
      const change = { op: "edit", ...(typeof title === "string" ? { title } : {}), ...(a.flags.has("--notes") || a.flags.has("--clear-notes") ? { notes } : {}) };
      const computer = computerOf(ctx, card.machine);
      await ctx.postOn(computer, `${baseOf(computer)}/cards/${encodeURIComponent(card.id)}`, change);
      const back = [typeof title === "string" ? `--title ${shellWord(card.title)}` : "", "notes" in change ? (card.notes ? `--notes ${shellWord(card.notes)}` : "--clear-notes") : ""].filter(Boolean).join(" ");
      return {
        text: `Changed ${plainName(card.title)}${typeof title === "string" ? `: now titled ${plainName(title)}` : ""}${"notes" in change ? (notes ? "; its notes are new" : "; its notes are cleared") : ""}.\n`,
        json: { card: { id: card.id, title: typeof title === "string" ? title : card.title, notes: "notes" in change ? notes : card.notes, before: { title: card.title, notes: card.notes } } },
        undo: `${ctx.self} inbox cards edit ${card.id} ${back}`,
        subject: card.title,
      };
    },
  },
];

interface Initiative {
  id: string;
  name: string;
  deleted_at: string | null;
}

async function initiativesOf(ctx: Ctx<never>): Promise<Initiative[]> {
  await boardOn(ctx);
  const answer = await ctx.read("/api/inbox/cards?machines=1");
  if (answer.status !== 200) refuse("inbox_unavailable", "Plannotator Inbox did not list the Board.");
  return ((answer.body?.initiatives ?? []) as (Initiative & { machine?: string })[]).filter((i) => !i.machine);
}

const named = (all: readonly Initiative[], name: string, deleted: boolean, self: string) =>
  all.find((i) => (i.deleted_at !== null) === deleted && (i.id === name || i.name.toLowerCase() === name.toLowerCase())) ??
  refuse("initiative_not_found", `No ${deleted ? "deleted " : ""}initiative ${plainName(name)}. Run '${self} inbox initiatives list${deleted ? " --deleted" : ""}'.`, "initiative");

export const INITIATIVE_COMMANDS: readonly Command<never>[] = [
  {
    noun: "initiatives",
    verb: "list",
    args: "[--deleted]",
    refs: 0,
    switches: ["--deleted"],
    help: "The Board's initiatives on this computer (the tags its cards go in), while the Board is on; --deleted lists the ones a restore can bring back.",
    example: "list",
    run: async (a, ctx) => {
      const deleted = a.flags.has("--deleted");
      const all = (await initiativesOf(ctx)).filter((i) => (i.deleted_at !== null) === deleted).map((i) => ({ id: i.id, name: i.name, deleted_at: i.deleted_at }));
      return { text: all.length ? `${all.map((i) => `${i.id}  ${plainName(i.name)}${i.deleted_at ? `  deleted` : ""}`).join("\n")}\n` : `No ${deleted ? "deleted " : ""}initiatives.\n`, json: { initiatives: all } };
    },
  },
  {
    noun: "initiatives",
    verb: "create",
    args: "<name>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "initiatives" },
    help: "Make an initiative, as the Board's New initiative, while the Board is on. It is recorded as yours. To put it on every linked computer too, rename or delete it there with tags.",
    example: 'create "Payments v2"',
    check: (a) => (a.words.length ? null : "create takes a name."),
    run: async (a, ctx) => {
      await initiativesOf(ctx);
      const name = a.words.join(" ").trim();
      const answer = await ctx.postOn(ctx.computers.find((c) => c.self)!, "/api/inbox/initiatives", { name });
      const made = answer.initiative as Initiative;
      return { text: `Made the initiative ${plainName(made.name)} (${made.id}).\n`, json: { initiative: made }, undo: `${ctx.self} inbox tags delete ${shellWord(made.name)}` };
    },
  },
  {
    noun: "initiatives",
    verb: "rename",
    args: "<initiative> <new name>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "initiatives/:id" },
    help: "Rename an initiative on this computer, while the Board is on. To rename it on every linked computer at once: tags rename.",
    example: 'rename ini_01JZ… "Payments v3"',
    check: (a) => (a.words.length >= 2 ? null : "rename takes the initiative (its id or name) and its new name."),
    run: async (a, ctx) => {
      const one = named(await initiativesOf(ctx), a.words[0]!, false, ctx.self);
      const name = a.words.slice(1).join(" ").trim();
      await ctx.postOn(ctx.computers.find((c) => c.self)!, `/api/inbox/initiatives/${encodeURIComponent(one.id)}`, { op: "rename", name });
      return { text: `Renamed ${plainName(one.name)} to ${plainName(name)}.\n`, json: { initiative: { id: one.id, name, was: one.name } }, undo: `${ctx.self} inbox initiatives rename ${one.id} ${shellWord(one.name)}` };
    },
  },
  {
    noun: "initiatives",
    verb: "restore",
    args: "<initiative>",
    refs: 0,
    words: "rest",
    route: { method: "POST", path: "initiatives/:id" },
    help: "Bring back a deleted initiative with its cards, as the Board's Undo does, while the Board is on (initiatives list --deleted names them).",
    example: "restore ini_01JZ…",
    check: (a) => (a.words.length ? null : "restore takes the initiative's id or name."),
    run: async (a, ctx) => {
      const one = named(await initiativesOf(ctx), a.words.join(" "), true, ctx.self);
      await ctx.postOn(ctx.computers.find((c) => c.self)!, `/api/inbox/initiatives/${encodeURIComponent(one.id)}`, { op: "restore" });
      return { text: `Brought back ${plainName(one.name)} with its cards.\n`, json: { initiative: { id: one.id, name: one.name } }, undo: `${ctx.self} inbox tags delete ${shellWord(one.name)}` };
    },
  },
];
