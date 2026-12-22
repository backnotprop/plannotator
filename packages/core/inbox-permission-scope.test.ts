import { describe, expect, test } from "bun:test";
import { permissionCovered, permissionScopeLine, permissionScopes, readPermissionScopeLine } from "./inbox-permission-scope";

const remembered = (repo: string, command: string) => permissionScopes(command)!.map((s) => permissionScopeLine(repo, s));

describe("a command allowed once is remembered by what it does and where, in its repo only", () => {
  const rules = remembered("plannotator", "aws s3 cp ./install.sh s3://acme-install/scripts/install.sh");

  test("another upload to the same bucket goes without asking", () => {
    expect(rules).toEqual(["In plannotator, agents may run `aws s3 cp` on `s3://acme-install` without asking."]);
    expect(permissionCovered("aws s3 cp ./uninstall.sh s3://acme-install/scripts/", "plannotator", rules)).toBe(true);
    expect(permissionCovered("cd dist && aws s3 cp a.sh s3://acme-install/a.sh", "plannotator", rules)).toBe(true);
  });

  test("another bucket, another action, another repo, or one more step is asked", () => {
    expect(permissionCovered("aws s3 cp ./install.sh s3://other-bucket/", "plannotator", rules)).toBe(false);
    expect(permissionCovered("aws s3 rm s3://acme-install/scripts/install.sh", "plannotator", rules)).toBe(false);
    expect(permissionCovered("aws s3 cp ./install.sh s3://acme-install/", "spaces", rules)).toBe(false);
    expect(permissionCovered("aws s3 cp a s3://acme-install/a && rm -rf dist", "plannotator", rules)).toBe(false);
    expect(permissionCovered("aws s3 cp a s3://acme-install/a s3://other/b", "plannotator", rules)).toBe(false);
    expect(permissionCovered("aws s3 cp a s3://acme-install/a --profile prod", "plannotator", rules)).toBe(false);
  });

  test("what it cannot read for sure is never remembered or answered", () => {
    for (const command of ["aws s3 cp $(ls) s3://acme-install/", "aws s3 cp a s3://acme-install/ > log", "sh -c 'aws s3 cp a s3://acme-install/' `x`", "aws s3 cp 'a s3://acme-install/"]) {
      expect(permissionScopes(command)).toBeNull();
      expect(permissionCovered(command, "plannotator", rules)).toBe(false);
    }
  });

  test("a curl that sends or signs in is its exact text, never its host", () => {
    const read = remembered("plannotator", "curl -s https://api.example.com/v1/health");
    expect(permissionCovered("curl https://api.example.com/v1/other", "plannotator", read)).toBe(true);
    expect(permissionCovered("curl -X DELETE https://api.example.com/v1/items/1", "plannotator", read)).toBe(false);
  });

  test("any other command is remembered as its exact text", () => {
    const rules = remembered("plannotator", "bun run   build:hook");
    expect(rules).toEqual(["In plannotator, agents may run `bun run build:hook` without asking."]);
    expect(permissionCovered("bun run build:hook", "plannotator", rules)).toBe(true);
    expect(permissionCovered("bun run build:hook --watch", "plannotator", rules)).toBe(false);
    expect(readPermissionScopeLine("Agents may run anything without asking.")).toBeNull();
  });
});
