import { INBOX_CLOUD_WAKE_TIMEOUT_MS, INBOX_COPILOT_GH_MISSING, inboxCopilotPull } from "@plannotator/core/inbox-cloud";
import { ghScopedRuntime } from "@plannotator/shared/pr-github-account";
import type { CommandResult, PRRuntime } from "@plannotator/shared/pr-types";
import type { CloudPostResult } from "./inbox-cloud-post";
import { prCommandRuntime } from "./pr";

const PULL_QUERY =
  "query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){viewerPermission pullRequest(number:$number){state locked comments(last:50){nodes{body viewerDidAuthor}}}}}";

type Repository = { viewerPermission?: string; pullRequest?: { state?: string; locked?: boolean; comments?: { nodes?: { body?: string; viewerDidAuthor?: boolean }[] } } | null };

const CAN_WRITE = new Set(["ADMIN", "MAINTAIN", "WRITE"]);
const NO_NETWORK = /could not resolve|no such host|connection refused|network is unreachable|i\/o timeout|dial tcp|TLS handshake|EOF/i;

type Ran = { kind: "ran"; result: CommandResult } | { kind: "missing" } | { kind: "timeout" };

async function gh(runtime: PRRuntime, args: string[], signal: AbortSignal): Promise<Ran> {
  try {
    const result = await runtime.runCommand("gh", args, { signal });
    return signal.aborted ? { kind: "timeout" } : { kind: "ran", result };
  } catch (error) {
    if (signal.aborted) return { kind: "timeout" };
    return /ENOENT|not found|No such file/i.test(error instanceof Error ? `${(error as { code?: string }).code ?? ""} ${error.message}` : String(error)) ? { kind: "missing" } : { kind: "timeout" };
  }
}

/** gh's refusal as the HTTP status the wake line words (core `inboxCloudStatusWords`), or null: it never reached GitHub. */
function refusal(stderr: string): number | null {
  if (/auth login|not logged in|not authenticated|bad credentials|HTTP 401/i.test(stderr)) return 401;
  if (/HTTP 429|rate limit/i.test(stderr)) return 429;
  if (/HTTP 5\d\d/i.test(stderr)) return 502;
  if (/Could not resolve to a (Repository|PullRequest)|NOT_FOUND|HTTP 404/i.test(stderr)) return 404;
  if (/locked/i.test(stderr)) return 423;
  if (/HTTP 403|Resource not accessible|must have (write|push)/i.test(stderr)) return 403;
  if (NO_NETWORK.test(stderr)) return null;
  return 400;
}

const answered = (status: number): CloudPostResult => ({ kind: "answered", status, retryAfter: null, body: null });

/**
 * Whether the person's gh can wake Copilot on this pull request: it is open and unlocked, and their account may write to
 * its repository (Copilot answers only those). `landed`: a comment of theirs already carries `marker`. Nothing is posted.
 */
async function lookAt(runtime: PRRuntime, pull: { owner: string; repo: string; number: number }, marker: string | null, signal: AbortSignal): Promise<CloudPostResult | { kind: "ready"; landed: boolean }> {
  const ran = await gh(runtime, ["api", "graphql", "-f", `query=${PULL_QUERY}`, "-f", `owner=${pull.owner}`, "-f", `repo=${pull.repo}`, "-F", `number=${pull.number}`], signal);
  if (ran.kind === "missing") return answered(INBOX_COPILOT_GH_MISSING);
  if (ran.kind === "timeout") return { kind: "unreachable" };
  if (ran.result.exitCode !== 0) {
    const status = refusal(ran.result.stderr);
    return status === null ? { kind: "unreachable" } : answered(status);
  }
  let repository: Repository | null = null;
  try {
    repository = (JSON.parse(ran.result.stdout) as { data?: { repository?: Repository | null } }).data?.repository ?? null;
  } catch {
    return answered(400);
  }
  if (!repository?.pullRequest) return answered(404);
  if (repository.pullRequest.state !== "OPEN") return answered(410);
  if (repository.pullRequest.locked) return answered(423);
  if (!CAN_WRITE.has(repository.viewerPermission ?? "")) return answered(403);
  const landed = !!marker && (repository.pullRequest.comments?.nodes ?? []).some((node) => node.viewerDidAuthor === true && typeof node.body === "string" && node.body.includes(marker));
  return { kind: "ready", landed };
}

/**
 * Wake GitHub Copilot's cloud agent: one `@copilot` comment on its pull request, posted by the person's own gh (the
 * account chosen for that repository, else gh's active one). The Inbox holds no GitHub token. A comment that already
 * landed for the same replies (its hidden key) is not posted again; a comment that did not answer in time is `timeout`,
 * never posted again.
 */
export async function postCopilotComment(address: string, comment: string, options: { timeoutMs?: number } = {}): Promise<CloudPostResult> {
  const pull = inboxCopilotPull(address);
  if (!pull) return answered(404);
  const runtime = ghScopedRuntime(prCommandRuntime, { host: "github.com", owner: pull.owner, repo: pull.repo });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? INBOX_CLOUD_WAKE_TIMEOUT_MS);
  try {
    const marker = /<!-- (plannotator-[0-9a-f]{16}) -->/.exec(comment)?.[1] ?? null;
    const looked = await lookAt(runtime, pull, marker, controller.signal);
    if (looked.kind !== "ready") return looked;
    if (looked.landed) return answered(200);
    const ran = await gh(runtime, ["pr", "comment", pull.url, "--body", comment], controller.signal);
    if (ran.kind === "missing") return answered(INBOX_COPILOT_GH_MISSING);
    if (ran.kind === "timeout") return { kind: "timeout" };
    if (ran.result.exitCode === 0) return answered(201);
    const status = refusal(ran.result.stderr);
    // A retry looks for this comment's key first, so one that landed before the connection broke is not posted twice.
    return status === null ? { kind: "unreachable" } : answered(status);
  } finally {
    clearTimeout(timer);
  }
}

/** Settings' check for a Copilot pairing: the same look as a wake's, posting nothing. */
export async function checkCopilotPull(address: string, options: { timeoutMs?: number } = {}): Promise<CloudPostResult> {
  const pull = inboxCopilotPull(address);
  if (!pull) return answered(404);
  const runtime = ghScopedRuntime(prCommandRuntime, { host: "github.com", owner: pull.owner, repo: pull.repo });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? INBOX_CLOUD_WAKE_TIMEOUT_MS);
  try {
    const looked = await lookAt(runtime, pull, null, controller.signal);
    return looked.kind === "ready" ? answered(200) : looked;
  } finally {
    clearTimeout(timer);
  }
}
