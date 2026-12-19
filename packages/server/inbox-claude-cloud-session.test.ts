import { expect, test } from "bun:test";
import { claudeCloudStartOf } from "./inbox-claude-cloud-session";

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
