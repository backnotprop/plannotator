import { describe, expect, test } from "bun:test";
import { inboxMaskCredentials } from "./inbox-command-mask";

const awsKey = "Zq3vR8tLm2Xw/Pk9Ns4Hy7Bd+Fc1Gj6Kt0Vu5WeQ";

describe("inboxMaskCredentials", () => {
  test.each([
    ["docker run --env=API_KEY=made-up app", "docker run --env=[hidden] app"],
    ['$env:API_KEY="made-up"; ./deploy.ps1', "$env: [hidden]"],
    ["node x.js --config=API_KEY=made-up --verbose", "node x.js --config=[hidden] --verbose"],
    ["docker login -u bob -p made-up registry.example.com", "docker login -u bob [hidden] registry.example.com"],
    ["podman login -p made-up quay.io", "podman login [hidden] quay.io"],
    ["helm registry login -u bob -p made-up ghcr.io", "helm registry login -u bob [hidden] ghcr.io"],
    ["az login -u ada@example.com -p made-up", "az login -u ada@example.com [hidden]"],
    ["redis-cli -h cache.local -a made-up ping", "redis-cli -h cache.local [hidden] ping"],
    [`aws configure set aws_secret_access_key ${awsKey}`, "aws configure set aws_secret_access_key [hidden]"],
    [`echo "${awsKey}" >> ~/.aws/credentials`, 'echo " [hidden]'],
    ["git config --global user.password made-up", "git config --global user.password [hidden]"],
    ["npm config set //registry.npmjs.org/:_authToken made-up", "npm config set //registry.npmjs.org/:_authToken [hidden]"],
    ["gh secret set DEPLOY_KEY --body made-up", "gh secret set DEPLOY_KEY [hidden]"],
    ["kubectl create secret generic db --from-literal=pw=made-up", "kubectl create secret generic db --from-literal=[hidden]"],
    ["curl -X POST https://hooks.slack.com/services/T0/B0/made-up", "curl -X POST https://hooks.slack.com/[hidden]"],
    ["curl -d @msg.json https://discord.com/api/webhooks/123/made-up", "curl -d @msg.json https://discord.com/api/webhooks/[hidden]"],
    ["curl https://api.telegram.org/bot123456:made-up/sendMessage", "curl https://api.telegram.org/bot[hidden]"],
  ])("hides the credential in %s", (command, shown) => {
    expect(inboxMaskCredentials(command)).toBe(shown);
  });

  test.each([
    "git checkout 0123456789abcdef0123456789abcdef01234567",
    "docker run -p 8080:80 app",
    "rg password src",
    'git config user.name "Ada Novak"',
    "ls -a ~/work",
    "redis-cli ping",
    "cat src/webhook/handler.ts",
    "aws s3 ls s3://reports/2026/",
    "set -euo pipefail",
    "kubectl get secret db -o yaml",
  ])("leaves an ordinary command whole: %s", (command) => {
    expect(inboxMaskCredentials(command)).toBe(command);
  });
});
