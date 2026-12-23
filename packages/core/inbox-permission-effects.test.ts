import { expect, test } from "bun:test";
import { inboxPermissionCommandSummary, readInboxPermissionBody } from "./inbox-permission";

function summary(command: string) {
  const body = readInboxPermissionBody(["```", command, "```", "", "in `~/work/app`"].join("\n"));
  return inboxPermissionCommandSummary(body);
}

test.each([
  "git log --oneline | grep 'remove (old)'; echo \"post (x)\"",
  "/usr/bin/grep -n x a.ts",
  "/bin/cat src/log | /usr/bin/grep -F 'git push; rm -rf /tmp/out'",
  "rg -e 'curl https://example.test' -e 'unlink(name)' src",
  "printf '%s\\n' 'rm -rf ../tmp' # git push",
  "git log --grep='git push'",
])("literal text and system tools aren't evidence of an effect in %s", (command) => {
  expect(summary(command).effects).toEqual([]);
});

test.each([
  ["/usr/bin/grep -n 'remove (old)' /etc/hosts", ["Outside project"]],
  ["grep -f /tmp/patterns src", ["Outside project"]],
  ["echo 'rm -rf build' | sh", ["Deletes files"]],
  ["cat /usr/bin/grep", ["Outside project"]],
  ["grep -F 'post (x)' src; /bin/rm -rf build", ["Deletes files"]],
  ["echo \"$(curl https://example.test)\" > ../result", ["Sends data", "Outside project"]],
  ["printf '%s' 'done' > $HOME/file", ["Outside project"]],
  ["echo 'done' && /usr/bin/git push", ["Pushes changes"]],
  ["sh -c 'rm -rf build'", ["Deletes files"]],
  ["bash <<'END'\nrm -rf build\nEND", ["Deletes files"]],
] as const)("the rest of the command still contributes its own effects in %s", (command, expected) => {
  expect(summary(command).effects).toEqual(expected);
});

test.each([
  ["sh -c 'rm -rf build; node tools/wipe.js'", "Deletes files · more unknown"],
  ["/bin/bash -lc \"node tools/wipe.js && git push\"", "Pushes changes · more unknown"],
  [`sh -c 'rm "$1"' _ ~/.cache/old`, "Deletes files · Outside project"],
  [`python3 -c "import shutil; shutil.rmtree('x'); os.system('node tools/wipe.js')"`, "Deletes files · more unknown"],
  ["find . -name x -exec rm {} \\; -exec node wipe.js \\;", "Deletes files · more unknown"],
  ["sh -c 'rm -rf build && rm -rf dist'", "Deletes files"],
  ["sh -c 'curl \"https://example.test/a;b\"'", "Sends data"],
  ["sh -c 'grep \"remove (old)\" log; echo \"git push\"'", "Effects unknown"],
  ["sh -c 'echo \"$1\"' example 'rm -rf build; node tools/wipe.js'", "Effects unknown"],
  ["grep \"sh -c 'rm -rf build; node tools/wipe.js'\" log", "Effects unknown"],
  ["echo \"sh -c 'rm -rf build; node tools/wipe.js'\"", "Effects unknown"],
])("only the shell's script argument introduces nested commands in %s", (command, line) => {
  expect(summary(command).effectLine).toBe(line);
});
