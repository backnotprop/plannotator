/**
 * `plannotator plan <action>`: the hosted plan service's eleven agent tools from a shell, for agent hosts without MCP
 * and for a person at a terminal. Unreleased (HIDDEN_SUBCOMMANDS); its words are PLAN_COMMAND_USAGE in cli.ts.
 *
 * Each action is one `tools/call` to the service's `/mcp`, with the tool's own name and arguments, except:
 * put_file with `content` uploads the bytes first (`PUT /v1/files/{sha256}`) and sends their sha256 and size, and
 * wait_for_changes is one `GET /v1/plans/{id}/events?after=&wait=`. sign-in is `plannotator login --no-browser`: the
 * same computer key, kept where that sign-in keeps it (plannotator-account.ts), and the same address
 * (PLANNOTATOR_ACCOUNT_URL, or the origin signed in at). There is no sign-out here: `plannotator logout` also unties
 * the Inbox relay and drops paired phones, so it stays the person's own command.
 */
import { createHash } from "node:crypto";
import { createPlannotatorAccount, plainText } from "@plannotator/server/plannotator-account";
import { runAccountCommand, type AccountCommandDeps } from "./account-command";
import { hasHelpFlag, PLAN_COMMAND_USAGE } from "./cli";
import { inboxShellAgentOf } from "./inbox-call-command";
import { inboxHostSessionFromEnv } from "./inbox-mcp-shim";

/** Each tool's arguments, as the service names them. */
export const PLAN_TOOLS: Record<string, readonly string[]> = {
  create_plan: ["title", "summary", "repo", "idempotencyKey"],
  send_version: ["planId", "version", "title", "summary", "goal", "phases", "decisions", "idempotencyKey"],
  update_step: ["planId", "stepId", "status", "note", "idempotencyKey"],
  put_file: ["planId", "path", "kind", "content", "sha256", "size", "label", "askApproval", "idempotencyKey"],
  ask_question: ["planId", "prompt", "choices", "pick", "why", "stepId", "questionId", "idempotencyKey"],
  post_message: ["planId", "text", "idempotencyKey"],
  add_decision: ["planId", "id", "title", "chosen", "turnedDown", "why", "cost", "idempotencyKey"],
  update_pr: ["planId", "repo", "number", "title", "state", "reviews", "stepId", "idempotencyKey"],
  finish_plan: ["planId", "idempotencyKey"],
  read_plan: ["planId"],
  wait_for_changes: ["planId", "after", "wait"],
};
const NUMBERS = new Set(["version", "size", "number", "reviews", "after", "wait"]);
const JSON_VALUES = new Set(["phases", "decisions", "choices"]);
const MCP_PROTOCOL = "2026-07-28";

export const PLAN_WORDS = {
  noAddress: "The plan service address is not set. Set PLANNOTATOR_ACCOUNT_URL to it, then run 'plannotator plan sign-in'.",
  signedOut: "Not signed in to the plan service. Run 'plannotator plan sign-in'.",
  unreachable: (origin: string) => `Couldn't reach the plan service at ${origin}.`,
};

export interface PlanCommandDeps extends AccountCommandDeps {
  /** stdin's bytes, read when a value is `-`. */
  stdin?: () => Promise<Uint8Array>;
  version?: string;
}

type Answer = { ok: true; body: any } | { ok: false; line: string };

export async function runPlanCommand(argv: string[], deps: PlanCommandDeps): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const [first, ...rest] = argv;
  if (!first || hasHelpFlag(argv)) {
    out(PLAN_COMMAND_USAGE);
    return 0;
  }
  const action = first.replace(/-/g, "_");
  const account = createPlannotatorAccount({ dataDir: deps.dataDir, env: deps.env, vault: deps.vault, fetch: deps.fetch, live: deps.live });
  const origin = account.meta()?.origin ?? account.origin();
  if (!origin) {
    err(PLAN_WORDS.noAddress);
    return 1;
  }
  if (action === "sign_in") return runAccountCommand("login", ["--no-browser"], deps);
  const params = PLAN_TOOLS[action];
  if (!params) {
    err(`Unknown action: ${first}. Run 'plannotator plan --help'.`);
    return 2;
  }

  const readStdin = deps.stdin ?? (async () => new Uint8Array(await Bun.stdin.arrayBuffer()));
  const args: Record<string, unknown> = {};
  let asJson = false;
  let agent: string | undefined;
  let team: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith("--")) {
      try {
        Object.assign(args, JSON.parse(token === "-" ? new TextDecoder().decode(await readStdin()) : token));
      } catch {
        err(`Not a JSON object: ${token}`);
        return 2;
      }
      continue;
    }
    const name = token.slice(2);
    if (name === "json") {
      asJson = true;
      continue;
    }
    const next = rest[i + 1];
    const hasValue = next !== undefined && !next.startsWith("--");
    if (name === "askApproval" && (!hasValue || (next !== "true" && next !== "false"))) {
      args.askApproval = true;
      continue;
    }
    if (!hasValue) {
      err(`--${name} needs a value.`);
      return 2;
    }
    i += 1;
    if (name === "agent") agent = next;
    else if (name === "team") team = next;
    else if (!params.includes(name)) {
      err(`${first} takes ${params.map((p) => `--${p}`).join(", ")}; not --${name}.`);
      return 2;
    } else if (next === "-") {
      const bytes = await readStdin();
      args[name] = name === "content" ? bytes : new TextDecoder().decode(bytes);
    } else args[name] = next;
    if (name === "askApproval") args.askApproval = next === "true";
    else if (NUMBERS.has(name) && typeof args[name] === "string") args[name] = Number(args[name]);
    else if (JSON_VALUES.has(name) && typeof args[name] === "string") {
      try {
        args[name] = JSON.parse(args[name] as string);
      } catch {
        err(`--${name} must be JSON.`);
        return 2;
      }
    }
  }

  const key = await account.computerKey();
  if (!key) {
    err(PLAN_WORDS.signedOut);
    return 1;
  }
  const env = deps.env as Record<string, string | undefined>;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "x-plannotator-agent": agent ?? inboxHostSessionFromEnv(env)?.name ?? inboxShellAgentOf(env)?.name ?? "Terminal",
    ...(team ? { "x-plannotator-team": team } : {}),
  };
  const doFetch = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));

  const request = async (method: string, path: string, extra: Record<string, string> = {}, body?: BodyInit): Promise<Answer> => {
    let res: Response;
    try {
      res = await doFetch(`${origin}${path}`, { method, headers: { ...headers, ...extra }, body, redirect: "manual", signal: AbortSignal.timeout(60_000) });
    } catch {
      return { ok: false, line: PLAN_WORDS.unreachable(origin) };
    }
    const json = (await res.json().catch(() => null)) as any;
    const requestId = res.headers.get("x-request-id") ?? json?.error?.requestId;
    const id = requestId ? ` (request ${requestId})` : "";
    if (!res.ok) return { ok: false, line: json?.error?.code ? `${json.error.code}: ${json.error.message}${id}` : `HTTP ${res.status}${id}` };
    if (path !== "/mcp") return { ok: true, body: json };
    if (json?.error) return { ok: false, line: `${json.error.message ?? "MCP error"}${id}` };
    const text = String(json?.result?.content?.[0]?.text ?? "");
    if (json?.result?.isError) return { ok: false, line: `${text}${id}` };
    try {
      return { ok: true, body: JSON.parse(text) };
    } catch {
      return { ok: true, body: text };
    }
  };

  const callTool = (name: string, toolArgs: Record<string, unknown>) =>
    request(
      "POST",
      "/mcp",
      { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MCP_PROTOCOL, "mcp-method": "tools/call", "mcp-name": name },
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: toolArgs,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "plannotator", version: deps.version ?? "dev" },
          },
        },
      }),
    );

  let answer: Answer;
  if (action === "wait_for_changes") {
    const query = new URLSearchParams();
    if (args.after !== undefined) query.set("after", String(args.after));
    query.set("wait", String(args.wait ?? 25));
    answer = await request("GET", `/v1/plans/${encodeURIComponent(String(args.planId ?? ""))}/events?${query}`);
    if (answer.ok) {
      const items = Array.isArray(answer.body?.items) ? answer.body.items : [];
      answer = { ok: true, body: { items, last: items.at(-1)?.seq ?? args.after } };
    }
  } else if (action === "put_file" && args.content !== undefined) {
    const bytes = typeof args.content === "string" ? new TextEncoder().encode(args.content) : (args.content as Uint8Array);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    answer = await request("PUT", `/v1/files/${sha256}${team ? `?team=${encodeURIComponent(team)}` : ""}`, { "content-type": Bun.file(String(args.path ?? "")).type }, new Blob([bytes as Uint8Array<ArrayBuffer>]));
    const { content: _content, ...attached } = args;
    if (answer.ok) answer = await callTool(action, { ...attached, sha256, size: bytes.byteLength });
  } else {
    answer = await callTool(action, args);
  }

  if (!answer.ok) {
    err(plainText(answer.line));
    return 1;
  }
  if (asJson) out(JSON.stringify(answer.body));
  else for (const line of plainLines(action, answer.body)) out(plainText(line));
  return 0;
}

/** One or two lines an agent can act on; `--json` has the rest. */
function plainLines(action: string, body: any): string[] {
  if (action === "create_plan") return [`Created plan ${body.id} (seq ${body.seq}). Pass --planId ${body.id} to the other actions.`];
  if (action === "read_plan") {
    const state = body.state ?? {};
    const steps = (state.steps ?? []).map((s: any) => `  ${s.id} ${s.status}: ${s.title}`);
    return [`${state.title}: ${state.stage}, version ${state.version}, seq ${body.seq ?? state.seq}.`, ...steps];
  }
  if (action === "wait_for_changes") {
    if (!body.items.length) return [`Nothing new. Wait again with --after ${body.last}.`];
    const lines = body.items.map(({ seq, by, event }: any) => {
      const { type, ...fields } = event ?? {};
      return `${seq} ${type} by ${by?.name ?? "?"}: ${JSON.stringify(fields)}`;
    });
    return [...lines, `Next: --after ${body.last}.`];
  }
  if (typeof body !== "object" || body === null) return [String(body)];
  return [`${body.questionId ? `Asked ${body.questionId}. ` : ""}The plan is ${body.stage} (seq ${body.seq}).`];
}
