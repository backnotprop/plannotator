import { expect, test } from "bun:test";
import { inboxPermissionCommandSummary, readInboxPermissionBody } from "./inbox-permission";

function effects(command: string) {
  const body = readInboxPermissionBody(["```", command, "```", "", "in `~/work/app`"].join("\n"));
  return inboxPermissionCommandSummary(body).effects;
}

test.each([
  "git log --oneline | grep 'remove (old)'; echo \"post (x)\"",
  "/usr/bin/grep -n x a.ts",
  "/bin/cat src/log | /usr/bin/grep -F 'git push; rm -rf /tmp/out'",
  "rg -e 'curl https://example.test' -e 'unlink(name)' src",
  "printf '%s\\n' 'rm -rf ../tmp' # git push",
  "git log --grep='git push'",
])("literal text and system tools aren't evidence of an effect in %s", (command) => {
  expect(effects(command)).toEqual([]);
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
  expect(effects(command)).toEqual(expected);
});
