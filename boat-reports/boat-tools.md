# boat-tools: an agent's own Inbox tools on its boat machine

## What I built

- `packages/server/inbox-launch-boat-tools.ts`: `createLaunchBoatTools({ calls, mcp, home?, log? })`, a `LaunchBoatTools`. `ready()` puts the MCP script on the machine and returns `{ command: "sh", args: [<home>/.plannotator/inbox-mcp.sh, <home>], env: {} }`. `ended()` stops listening and lets go of any call still waiting.
- `packages/server/inbox-boat-process.ts`: the extra channel on the process's stderr (`BoatProcessEvents.channel`, `BOAT_CHANNEL_MARK`, `boatChannels`).
- `packages/server/inbox-launch-boat.ts` `boatChild`: one line that passes the channel on (`channel: (line) => boatChannels.heard(calls.fetch, machine, line)`).
- Tests: `packages/server/inbox-launch-boat-tools.test.ts` (new) and three new tests in `packages/server/inbox-boat-process.test.ts`.

## How it works

- **On the machine.** The agent's MCP server is plain `sh` plus coreutils, `sed` and `od`. It finds its channel through the pid files `inbox-boat-process.ts` already writes: one of those runners is its ancestor. It base64-encodes each JSON-RPC line, writes it to the channel in frames of 4000 bytes at most (`<id> <n> <part>`, then `<id> . <count>`), and waits for `~/.plannotator/mcp/<id>`. If no answer comes in 20 s it sends the call again with the same id.
- **The channel.** The runner (`RUN`) now gives the agent a FIFO, `chan` in its process folder, as its stderr, and one `cat` copies that FIFO into boat's stderr. The script writes the same FIFO. Each frame is a single write below `PIPE_BUF`, so the agent's own stderr can never split one. `attachBoatProcess` pulls the frames out of stderr, including a frame or mark split across stream pieces, and the agent's stderr reads exactly as it wrote it. It is still one stream per agent.
  - I first tried reopening `/proc/<runner>/fd/4`. The fake boat's stderr is a socket, and a socket can't be reopened through `/proc` (ENXIO). Real boat's may be a socket too, so I dropped that approach.
- **In the Inbox.** `boatChannels` is a map keyed by boat account (`fetch`) and machine, holding one listener per launch. When a call is complete, it is translated there→here and answered by `createInboxMcpServer` through `createMcpHandler`, the same path `/mcp` and the agent door use:
  - `tools/call` arguments are filled the way the local shim fills them (`fillInboxToolArguments`'s sets): the launch's session (`root.to.session` once `session_ref` is set), its host and name, and `project_path` set to the person's folder.
  - Any other `agent_session`, `agent_host`, `project_path` or `all_projects` is refused.
  - `send_message` and `card` get the idempotency key `boat-<call id>` if the agent gave none.
  - The answer is translated here→there and written back with one boat command (`PUT`: write the file, then `mv`). It is retried if it fails, and a repeat write is harmless.
- **Files.**
  - Body pictures: each path is checked on the machine (one command), planned with `planAgentBodyPictures` (the same plan `plannotator inbox call` uses for a paired agent), fetched, and passed in as `inlineImageFiles`.
  - Attachments: `recordAttachments` runs `recordInboxAttachments`'s checks with the same refusal text (`.env` family on both the named and the real path, folder, not a regular file, no such file) before reading any file. Every file is checked before any is read, and the 100 MB upload limit applies. They are stored as uploads, so they open after the machine is gone. The tool's answer names the agent's own file path, as a local answer does.
  - Prototype files are attachments, so the same rules apply. A running-app prototype is refused the way a cloud agent's is (`contentOnlyPrototypeApps`), because that app runs on the machine.
- **Waiting for the session.** A `tools/call` that comes in before the session is known subscribes to the store until `settleLaunch` names it. There is no polling.
- **Never twice.** A call that is already being answered ignores repeats of itself. An answered call keeps its answer (the last 64 per agent) and rewrites it if asked again. After an Inbox restart the cache is empty, so the call runs again with the same idempotency key and the store replays the first message.
- **Idle cost.** An idle agent costs one map entry: no timer, stream or request, and no polling in the Inbox. While a call is open, the script on the machine waits by checking for its answer file every 0.1–1 s; nothing in the Inbox polls.

## Tests (each requirement)

- **Done**: "a question with a picture from its machine, and the person's answer back: the thread is the one made here".
  - The fake Codex runs on the fake boat and really starts the MCP script from its thread config.
  - It sends a `:::question` with `![screen](shot.png)`. The picture exists only on the machine.
  - The person picks Blue, and the answer reaches Codex as its next turn.
  - Then it calls `read_thread`, `search` and `steps`, attaches `notes.md`, and is refused for `.env`, a folder and a missing file.
  - The same sequence runs against a local launch whose tools are the Inbox's `/mcp` behind the real `fillInboxToolArguments`.
  - **Result:** the two threads (bodies, authors, questions, pictures and their bytes, attachments) and every tool answer are identical word for word, after ids, times and the folder are normalized.
  - The test also checks that there is one stream, that the key appears in no script, command or config, and that the attachment still opens after the fake boat is stopped.
- "a call made before its session is known waits for it, then is that session's".
- "it can only be itself": another session, host, project or `all_projects` is refused and nothing is written; its own folder on the machine maps to its project here.
- "answers lost on the way, a dropped stream and an Inbox that restarts: every message posted once".
- "an idle agent costs nothing": no boat request for 2.5 s while idle, and one stream.
- In `inbox-boat-process.test.ts`:
  - channel lines come out whole and separate from the agent's stderr;
  - a mark or line split across stream pieces waits for the rest;
  - listeners are kept per account and machine.

## Commands run

- `bun install --frozen-lockfile`: ok.
- `bun test packages/server/inbox-launch-boat-tools.test.ts packages/server/inbox-boat-process.test.ts packages/server/inbox-launch-boat.test.ts`: 27 pass, 0 fail.
- `bun test packages/server/inbox-launch-codex.test.ts` (it uses the fake Codex I changed): 52 pass, 0 fail.
- `bunx tsc --noEmit -p packages/server/tsconfig.json`: passes. I checked that it catches a planted error. That config excludes `*.test.ts`, so the test files are only checked by Bun running them.
- No wire field changed, so I did not run `scripts/mobile`.

## Not checked

- **The rest of the `/mcp` route.** I call `createInboxMcpServer` directly, as asked. The route in `inbox.ts` also does `noteMcpPresence` (a talking session counts as live), `refusedToolCall`, `withoutOffSteps` and `withRuntimeAgentName`, and none of these run for a boat call. If presence or the off-steps strip matters for launched agents, the wiring can pass a hook. Proposed: an optional `admit(body)` in `LaunchBoatToolsOptions`, with no interface change.
- **Wiring in `inbox.ts`.** Nothing there creates `createLaunchBoat` yet. Whoever wires it passes `createLaunchBoatTools({ calls, mcp: mcpContext })` with the Inbox's own `mcpContext`.
- **Absolute picture paths.** A body picture with an absolute src on the machine (`![](/home/user/x/shot.png)`) is renamed in the stored body to its file name, which `planAgentBodyPictures` does for a paired agent too. Relative srcs, which are the common case and the tested one, are unchanged. A local agent's body would keep the absolute path, so this is a small word difference in that case only.
- **`submit_guide` files and `fetch_file`.** Only `body`, `attachments` and `approval` paths are fetched from the machine.
- **Long waits.** A call that waits for its session waits as long as the launch exists, with no deadline.

## Only a real boat machine can confirm

- That `/bin/sh` is dash and its `printf` makes one `write()` per frame. I keep frames under 4000 bytes for that reason.
- That a fresh image has `mkfifo`, `base64 -w`, `od`, `readlink -f`, `stat -Lc`, `sed`, and a readable `/proc/<pid>/status`.
- That boat's stream carries stderr bytes untouched (frames are ASCII), and how large an exec's `stdin` and `stdout` may be:
  - files are fetched as base64 on stdout, and a large attachment may need `boatMachine.get` (download URL) instead; the fake has no download URL;
  - answers are written through `stdin`.
- What env real Codex gives its MCP servers. The script takes its home folder as an argument, and `sh` is expected on the default `PATH`.

## A gap in the test world (not boat)

A launch whose Inbox doesn't sweep for about 3 s after it begins stays "starting" for good. This happens for a local launch too, and with no tools plugged in. So my tests run each world's conversation right after its setup. It is worth a look by whoever owns `inbox-launch.ts`.

## Files touched outside my own

- `packages/server/inbox-launch-boat.ts`: in `boatChild`, the import of `boatChannels` and two lines passing `channel` on. Nothing else.
- `tests/helpers/fake-codex-launch.ts`:
  - it keeps the thread's `config`;
  - a `TOOL:{ name, arguments }` turn starts the `plannotator-inbox` MCP server (from the config, else from `config.toml`), calls the tool with `_meta.threadId` and Codex's turn metadata, and logs a `tool` event;
  - turns record `startedAt`;
  - about 30 lines, all additive.
- `docs/agent-guides/inbox-launch.md`: one paragraph, "Its Inbox tools there", in the boat section.
