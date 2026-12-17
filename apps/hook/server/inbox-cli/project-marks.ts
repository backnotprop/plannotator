/**
 * `plannotator inbox projects picture|tag|untag`: a project's Set icon… (its letters on a colour, or a picture), and its
 * ⋯ → Add tag. Both live on the project's own computer and go through the window's forward for a linked one; a change
 * for one that is away waits there and goes when it is back.
 */

import { readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { type Command, labelOf, type Ref, refuse, shellWord } from "./commands";

const TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
const PICTURE_MAX = 512 * 1024;

const line = (self: string, words: string, { computer }: Ref) => `${self} inbox projects ${words}${computer.self || !computer.id ? "" : ` --computer ${computer.id}`}`;

function tagChange(on: boolean): Command<Ref> {
  const verb = on ? "tag" : "untag";
  return {
    noun: "projects",
    verb,
    args: "<project> <tag>",
    refs: 1,
    words: "rest",
    route: { method: "POST", path: "projects/:id/tags" },
    help: on ? "Put a project in a tag, by the tag's name, as its ⋯ → Add tag does; a new name makes the tag." : "Take a project out of a tag.",
    example: `${verb} api release`,
    check: (a) => (a.words.length ? null : `${verb} takes a tag's name.`),
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      const name = a.words.join(" ").trim();
      const answer = await ctx.post(ref, { name, on });
      const undo = line(ctx.self, `${on ? "untag" : "tag"} ${ref.folder.id} ${shellWord(name)}`, ref);
      if (answer.held) return { text: "", json: { project: { id: ref.folder.id, name: ref.folder.name } }, undo, subject: ref.folder.name };
      return { text: `${on ? "Tagged" : "Took"} ${labelOf(ref.folder, ref.computer)} ${on ? "" : "out of "}#${name}.\n`, json: { project: { id: ref.folder.id, name: ref.folder.name }, tag: name, on }, undo, subject: ref.folder.name };
    },
  };
}

export const PROJECT_MARK_COMMANDS: readonly Command<Ref>[] = [
  {
    noun: "projects",
    verb: "picture",
    args: "<project> --letters <0-7> | --file <image> | --reset",
    refs: 1,
    flags: ["--letters", "--file"],
    switches: ["--reset"],
    route: { method: "POST", path: "projects/:id/picture" },
    help: "Set a project's icon, as its Set icon… does: its letters on one of the window's 8 colours (0 to 7), a picture (PNG, JPEG, GIF, WebP or SVG, at most 512 KB), or --reset for the picture its repository gives.",
    example: "picture api --letters 3",
    check: (a) => {
      const given = ["--letters", "--file", "--reset"].filter((f) => a.flags.has(f));
      if (given.length !== 1) return "picture takes one of --letters <0-7>, --file <image> or --reset.";
      const hue = a.flags.get("--letters");
      if (typeof hue === "string" && !/^[0-7]$/.test(hue)) return "--letters takes a colour from 0 to 7.";
      const file = a.flags.get("--file");
      if (typeof file === "string" && !TYPES[extname(file).toLowerCase()]) return "--file takes a PNG, JPEG, GIF, WebP or SVG image.";
      return null;
    },
    run: async (a, ctx) => {
      const ref = a.refs[0]!;
      // What it shows now, so the undo puts back exactly that: a picture uploaded in the window cannot be sent back by
      // a command, so it is never replaced or removed by one; an icon picked there with a glyph or an agent's icon, the same.
      const now = ref.folder as { picture?: unknown; look?: { hue?: number; glyph?: string; face?: string } | null };
      if (now.picture !== undefined || now.look?.face || now.look?.glyph) {
        refuse("person_value", `${labelOf(ref.folder, ref.computer)} shows an icon set in the window (${now.picture !== undefined ? "an uploaded picture" : "a picked icon"}), which may be the person's. A command does not replace or remove it: it could not be put back. Nothing changed.`, "project");
      }
      const back = typeof now.look?.hue === "number" ? `--letters ${now.look.hue}` : "--reset";
      const hue = a.flags.get("--letters");
      const file = a.flags.get("--file");
      const name = labelOf(ref.folder, ref.computer);
      if (typeof hue === "string") {
        await ctx.post(ref, { look: { hue: Number(hue) } });
        return { text: `${name} shows its letters on colour ${hue}.\n`, json: { project: { id: ref.folder.id, name: ref.folder.name }, letters: Number(hue) }, undo: line(ctx.self, `picture ${ref.folder.id} ${back}`, ref), subject: ref.folder.name };
      }
      if (typeof file === "string") {
        let bytes: Buffer | null = null;
        try {
          if (statSync(file).size <= PICTURE_MAX) bytes = readFileSync(file);
        } catch {
          refuse("file_not_found", `${file} could not be read. Nothing changed.`, "file");
        }
        if (!bytes) return refuse("validation_error", "The picture is more than 512 KB. Nothing changed.", "file");
        await ctx.post(ref, { look: null });
        await ctx.post(ref, { picture: `data:${TYPES[extname(file).toLowerCase()]};base64,${bytes.toString("base64")}` });
        return { text: `${name} shows the picture now.\n`, json: { project: { id: ref.folder.id, name: ref.folder.name }, picture: true }, undo: line(ctx.self, `picture ${ref.folder.id} ${back}`, ref), subject: ref.folder.name };
      }
      await ctx.post(ref, { look: null });
      await ctx.post(ref, { picture: null });
      return { text: `${name} shows the picture its repository gives again (or its letters).\n`, json: { project: { id: ref.folder.id, name: ref.folder.name }, reset: true }, undo: back === "--reset" ? null : line(ctx.self, `picture ${ref.folder.id} ${back}`, ref), subject: ref.folder.name };
    },
  },
  tagChange(true),
  tagChange(false),
];

