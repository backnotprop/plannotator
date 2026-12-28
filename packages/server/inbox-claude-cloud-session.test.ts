import { expect, test } from "bun:test";
import { claudeCloudStartOf, createClaudeCodeSessionWaker } from "./inbox-claude-cloud-session";

// The terminal output of `claude --cloud` refusing to upload a folder: each word placed with a cursor move, and a lone control byte after the message.
const REFUSED = "\u001b7\u001b[r\u001b8\u001b[?25h\u001b[38;2;255;107;128mError:\u001b[8GNot\u001b[12Guploading\u001b[22Gthis\u001b[27Gworking\u001b[35Gtree:\u001b[41GGIT_CONFIG_COUNT\u001b[58Gin\u001b[61GClaude\u001b[68GCode’s\u001b[39m\r\r\n\u001b[38;2;255;107;128menvironment\u001b[13G(set\u001b[18Gby\u001b[21Gyour\u001b[26Gshell\u001b[32Gor\u001b[35Gyour\u001b[40GClaude\u001b[47GCode\u001b[52Gsettings)\u001b[62Gcarries\u001b[70Gan\u001b[73Ginclude,\u001b[39m\r\r\n\u001b[38;2;255;107;128mcore.attributesFile,\u001b[22Gattr.tree\u001b[32Gor\u001b[35Gcore.ignoreCase,\u001b[52Gor\u001b[55Gdoes\u001b[60Gnot\u001b[64Gparse,\u001b[71Gand\u001b[75Gthe\u001b[39m\r\r\n\u001b[38;2;255;107;128mupload\u001b[8Gcannot\u001b[15Gfollow\u001b[22Gthat\u001b[27Gsetting,\u001b[36Gso\u001b[39Ga\u001b[41Gfile\u001b[46Ggit\u001b[50Gwould\u001b[56Gchange\u001b[63Gbefore\u001b[70Gstoring\u001b[78Git\u001b[39m\r\r\n\u001b[38;2;255;107;128m(to\u001b[5Gencrypt\u001b[13Git,\u001b[17Gfor\u001b[21Gexample)\u001b[30Gcould\u001b[36Gbe\u001b[39Guploaded\u001b[48Gas\u001b[51Git\u001b[54Gis\u001b[57Gon\u001b[60Gdisk.\u001b[66GRemove\u001b[39m\r\r\n\u001b[38;2;255;107;128mGIT_CONFIG_COUNT\u001b[18Gfrom\u001b[23Gyour\u001b[28Gshell\u001b[34Gor\u001b[37Gyour\u001b[42GClaude\u001b[49GCode\u001b[54Gsettings,\u001b[64Gthen\u001b[69Gstart\u001b[75GClaude\u001b[39m\r\r\n\u001b[38;2;255;107;128mCode\u001b[6Gagain.\u001b[39m\r\r\n\u001b[?25h\u001b(B\u000f\u001b[0m\u001b[?1016l\u001b[?1006l\u001b[?1003l\u001b[?1002l\u001b[?1000l\u001b[>4m\u001b[?1004l\u001b[?2031l\u001b[?2004l\u001b[?7h\u001b[<u\u001b[?25h\u001b7\u001b[r\u001b8";

test.each<{ name: string; output: string; words: string | RegExp }>([
  {
    name: "a refusal placed with cursor moves reads as the CLI's whole message",
    output: REFUSED,
    words: /^Not uploading this working tree: GIT_CONFIG_COUNT in Claude Code’s environment .* Remove GIT_CONFIG_COUNT from your shell or your Claude Code settings, then start Claude Code again\.$/,
  },
  { name: "output with no error line reads as its last line", output: "Connecting\r\nsomething went wrong\r\n", words: "something went wrong" },
])("$name", ({ output, words }) => {
  expect(claudeCloudStartOf(output)).toEqual({ words: typeof words === "string" ? words : expect.stringMatching(words) });
});

const LINK = "View: https://claude.ai/code/session_01Real00000001?from=cli&m=0\r\n";
test.each<{ name: string; output: string; id: string | null }>([
  { name: "a task that names session_id is not read as the session", output: `Created cloud session: Rename session_id\r\n${LINK}`, id: "session_01Real00000001" },
  { name: "a link in the task, before anything was created, is not the session", output: "Look at https://claude.ai/code/session_01Other\r\n", id: null },
])("$name", ({ output, id }) => {
  const answer = claudeCloudStartOf(output);
  expect("id" in answer ? answer.id : null).toBe(id);
});

const PREFIX = "failed to send message to cloud session session_01A: ";
test.each<{ name: string; error?: string; stderr?: string; answer: object }>([
  { name: "a missing session is gone", error: `${PREFIX}Session not found: session_01A`, answer: { kind: "gone" } },
  { name: "an archived session is gone", error: "cloud session session_01A is archived and cannot accept new messages", answer: { kind: "gone", archived: true } },
  { name: "a computer that is offline did not lose the session", error: `${PREFIX}getaddrinfo ENOTFOUND api.anthropic.com`, answer: { kind: "failed", words: "getaddrinfo ENOTFOUND api.anthropic.com" } },
  { name: "a refusal on stderr alone says why", stderr: "Error: Cloud sessions are off for your organization\n", answer: { kind: "failed", words: "Cloud sessions are off for your organization" } },
  { name: "a lapsed login is the person's to fix", stderr: "Error: Login expired. Please run /login\n", answer: { kind: "failed", words: "Claude Code is signed out on this computer. Run claude there and sign in.", person: true } },
  { name: "a pairing or key in what it printed is never shown", stderr: "Error: refused plannotator-pairing-2.abcDEF123 for sk-ant-api03-xyz\n", answer: { kind: "failed", words: "refused … for …" } },
])("$name", async ({ error, stderr, answer }) => {
  const waker = createClaudeCodeSessionWaker({ run: async () => ({ kind: "exited", code: 1, stdout: error ? JSON.stringify({ ok: false, error }) : "", ...(stderr ? { stderr } : {}) }) });
  expect(await waker.send({ id: "session_01A" }, "hi", 1000)).toEqual(answer as never);
});
