#!/usr/bin/env node

// Opens the Plannotator Inbox in the browser (starting it in the background
// when it is not running) and prints its address, then a short guide to the
// Inbox for the agent, which reads this output. Returns at once.
const { exitWithFailure, runPlannotator } = require("../lib/run-plannotator");

// What the agent reads after the address: the same guide every
// /plannotator-inbox command carries (tests/inbox-guidance-parity.test.ts).
const GUIDE = [
  "",
  "## Using the Inbox",
  "",
  "The Plannotator Inbox is one window on this computer where you leave the person messages, `:::question` blocks they answer with a click, and files. They answer when they can. Nothing blocks: you send, then keep working or end your turn.",
  "",
  "- Use it for a decision truly theirs (taste, intent, money, risk, no way back: a :::question block), finished long work (short, pictures inline, files attached), or when they ask. If you can undo it, decide it yourself and say so in a line.",
  "- One thread per work stream, unless the person says otherwise.",
  "- Send with the `send_message` tool of the Inbox's MCP server, `plannotator inbox mcp`, with a markdown `body`.",
  "- send_message's result says whether the person's reply arrives in this session by itself. When it does, do not wait or poll for it: end your turn or go on with other work. When it does not, do what the send result says.",
  "- A decision in the Inbox stays there: when the person writes in the chat, say what waits and link its thread, but never also ask it in the chat with a blocking question tool (AskUserQuestion or similar). Ask in the chat only about something new they raised there that needs no pictures or files, or when they ask.",
  "- Be proactive about Inbox updates and replies the person would want. Don't withhold important updates or decisions or batch them for later, but be succinct and high level: their attention is limited, so optimize for it. Keep the checklist (steps) current, and log everything the person asks for (asks), each one's state kept true.",
  "- Never run `plannotator inbox` just to send: send_message starts a stopped Inbox itself, and bare `plannotator inbox` opens the window for the person.",
  "- Before your first send, run `plannotator inbox --help` and read it: every field, the full question syntax, and how to connect the MCP server.",
  "- The `plannotator` skill, where you have it, has more.",
  "",
  "## Your task",
  "",
  "Tell the user the Inbox's address above in one sentence, with the note under it when there is one (why no browser opened). This command starts no new work and resumes none: do anything else the person asked in the same message, otherwise stop there. For the rest of this session, use the Inbox as above: for a decision the person is not here to make, and to hand over long work you finished.",
].join("\n");

const word = process.argv.slice(2).join(" ").trim().toLowerCase();
if (word === "off" || word === "on") {
  const turned = runPlannotator(["inbox", word], { timeout: 30_000 });
  if (turned.error || turned.status !== 0) exitWithFailure(turned, `plannotator inbox ${word}`);
  process.stdout.write(turned.stdout);
  process.exit(0);
}

// The CLI waits up to 20 s for an Inbox it starts; never wait much longer.
const result = runPlannotator(["inbox", "--open"], { timeout: 30_000 });

if (result.error || result.status !== 0) {
  exitWithFailure(result, "plannotator inbox --open");
}

// Stderr says why no browser opened, when none did (a remote session).
const note = (result.stderr || "").trim();
process.stdout.write(`Plannotator Inbox: ${result.stdout.trim()}${note ? `\n${note}` : ""}\n${GUIDE}\n`);
