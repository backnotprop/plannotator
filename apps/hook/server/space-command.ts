/**
 * `plannotator space <action>`: the hosted service's agent tools from a shell, for agent hosts without MCP and for a
 * person at a terminal. Unreleased (HIDDEN_SUBCOMMANDS); its words are SPACE_COMMAND_USAGE in cli.ts.
 *
 * Each action is one `tools/call` to the service's `/mcp`, with the tool's own name and arguments, except:
 * put_file with `content` uploads the bytes first (`PUT /v1/files/{sha256}`) and sends their sha256 and size, and
 * wait_for_changes is one `GET /v1/spaces/{id}/events?after=&wait=`. sign-in is `plannotator login --no-browser`: the
 * same computer key, kept where that sign-in keeps it (plannotator-account.ts), and the same address
 * (PLANNOTATOR_ACCOUNT_URL, or the origin signed in at). There is no sign-out here: `plannotator logout` also unties
 * the Inbox relay and drops paired phones, so it stays the person's own command. Space ids are opaque: never parsed.
 */
import { createHash } from "node:crypto";
import { createPlannotatorAccount, plainText } from "@plannotator/server/plannotator-account";
import { runAccountCommand, type AccountCommandDeps } from "./account-command";
import { hasHelpFlag, SPACE_COMMAND_USAGE } from "./cli";
import { inboxShellAgentOf } from "./inbox-call-command";
import { inboxShellSessionFromEnv } from "./inbox-mcp-shim";

/** Each tool's arguments, as the service names them. */
export const SPACE_TOOLS: Record<string, readonly string[]> = {
  create_space: ["title", "summary", "repo", "idempotencyKey"],
  my_spaces: ["wait"],
  send_version: ["spaceId", "version", "title", "summary", "goal", "phases", "decisions", "idempotencyKey"],
  update_item: ["spaceId", "itemId", "status", "note", "idempotencyKey"],
  put_file: ["spaceId", "path", "kind", "content", "sha256", "size", "label", "askApproval", "idempotencyKey"],
  ask_question: ["spaceId", "prompt", "choices", "pick", "why", "itemId", "questionId", "idempotencyKey"],
  post_message: ["spaceId", "text", "idempotencyKey"],
  add_decision: ["spaceId", "id", "title", "chosen", "turnedDown", "why", "cost", "idempotencyKey"],
  put_reference: ["spaceId", "url", "kind", "provider", "key", "title", "state", "status", "assignee", "reviews", "itemId", "idempotencyKey"],
  remove_reference: ["spaceId", "url", "idempotencyKey"],
  reply_to_comment: ["spaceId", "commentId", "text", "resolve", "idempotencyKey"],
  finish_space: ["spaceId", "idempotencyKey"],
  read_space: ["spaceId"],
  search: ["query", "sort", "space", "who", "kind", "from", "to", "status", "limit", "offset"],
  wait_for_changes: ["spaceId", "after", "wait"],
};
const NUMBERS = new Set(["version", "size", "reviews", "after", "wait", "limit", "offset"]);
const JSON_VALUES = new Set(["phases", "decisions", "choices"]);
/** Flags that may stand alone for true. */
const SWITCHES = new Set(["askApproval", "resolve"]);
/** search's list filters: comma-separated on the command line. */
const LISTS = new Set(["space", "who", "kind"]);
const MCP_PROTOCOL = "2026-07-28";

export const SPACE_WORDS = {
  noAddress: "The Plannotator address is not set. Set PLANNOTATOR_ACCOUNT_URL to it, then run 'plannotator space sign-in'.",
  signedOut: "Not signed in to Plannotator. Run 'plannotator space sign-in'.",
  unreachable: (origin: string) => `Couldn't reach Plannotator at ${origin}.`,
  timedOut: (origin: string) => `No answer from Plannotator at ${origin} within 60 seconds.`,
  notAnAnswer: (status: number) => `HTTP ${status}: not a Plannotator answer`,
  badHeader: "--agent and --team must be plain text (Latin-1 letters, digits and punctuation).",
};

export interface SpaceCommandDeps extends AccountCommandDeps {
  /** stdin's bytes, read when a value is `-`. */
  stdin?: () => Promise<Uint8Array>;
  version?: string;
}

type Answer = { ok: true; body: any } | { ok: false; line: string };

export async function runSpaceCommand(argv: string[], deps: SpaceCommandDeps): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const [first, ...rest] = argv;
  if (!first || hasHelpFlag(argv)) {
    out(SPACE_COMMAND_USAGE);
    return 0;
  }
  const action = first.replace(/-/g, "_");
  const account = createPlannotatorAccount({ dataDir: deps.dataDir, env: deps.env, vault: deps.vault, fetch: deps.fetch, live: deps.live });
  const origin = account.meta()?.origin ?? account.origin();
  if (!origin) {
    err(SPACE_WORDS.noAddress);
    return 1;
  }
  if (action === "sign_in") return runAccountCommand("login", ["--no-browser"], deps);
  const params = SPACE_TOOLS[action];
  if (!params) {
    err(`Unknown action: ${first}. Run 'plannotator space --help'.`);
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
      let value: unknown;
      try {
        value = JSON.parse(token === "-" ? new TextDecoder().decode(await readStdin()) : token);
      } catch {}
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        err(`Not a JSON object: ${token}`);
        return 2;
      }
      Object.assign(args, value);
      continue;
    }
    const name = token.slice(2);
    if (name === "json") {
      asJson = true;
      continue;
    }
    if (name !== "agent" && name !== "team" && !params.includes(name)) {
      err(`${first} takes ${params.map((p) => `--${p}`).join(", ")}; not --${name}.`);
      return 2;
    }
    const next = rest[i + 1];
    const hasValue = next !== undefined && !next.startsWith("--");
    if (SWITCHES.has(name) && (!hasValue || (next !== "true" && next !== "false"))) {
      args[name] = true;
      continue;
    }
    if (!hasValue) {
      err(`--${name} needs a value.`);
      return 2;
    }
    i += 1;
    if (name === "agent") agent = next;
    else if (name === "team") team = next;
    else if (next === "-") {
      const bytes = await readStdin();
      args[name] = name === "content" ? bytes : new TextDecoder().decode(bytes);
    } else args[name] = next;
    if (SWITCHES.has(name)) args[name] = next === "true";
    else if (action === "search" && LISTS.has(name) && typeof args[name] === "string") args[name] = (args[name] as string).split(",").map((v) => v.trim()).filter(Boolean);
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

  if (action === "wait_for_changes" && args.after === undefined) {
    err("wait-for-changes needs --after: the seq the last call printed.");
    return 2;
  }
  const key = await account.computerKey();
  if (!key) {
    err(SPACE_WORDS.signedOut);
    return 1;
  }
  const env = deps.env as Record<string, string | undefined>;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "x-plannotator-agent": agent ?? inboxShellSessionFromEnv(env)?.name ?? inboxShellAgentOf(env)?.name ?? "Terminal",
    ...(team ? { "x-plannotator-team": team } : {}),
  };
  try {
    new Headers(headers);
  } catch {
    err(SPACE_WORDS.badHeader);
    return 2;
  }
  const doFetch = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));

  const request = async (method: string, path: string, extra: Record<string, string> = {}, body?: BodyInit): Promise<Answer> => {
    let res: Response;
    try {
      res = await doFetch(`${origin}${path}`, { method, headers: { ...headers, ...extra }, body, redirect: "manual", signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      return { ok: false, line: (error as Error)?.name === "TimeoutError" ? SPACE_WORDS.timedOut(origin) : SPACE_WORDS.unreachable(origin) };
    }
    const json = (await res.json().catch(() => null)) as any;
    const requestId = res.headers.get("x-request-id") ?? json?.error?.requestId;
    const id = requestId ? ` (request ${requestId})` : "";
    if (!res.ok) return { ok: false, line: json?.error?.code ? `${json.error.code}: ${json.error.message}${id}` : `HTTP ${res.status}${id}` };
    if (typeof json !== "object" || json === null) return { ok: false, line: `${SPACE_WORDS.notAnAnswer(res.status)}${id}` };
    if (path !== "/mcp") return { ok: true, body: json };
    if (json.error) return { ok: false, line: `${json.error.message ?? "MCP error"}${id}` };
    const text = json.result?.content?.[0]?.text;
    if (typeof text !== "string") return { ok: false, line: `${SPACE_WORDS.notAnAnswer(res.status)}${id}` };
    if (json.result.isError) return { ok: false, line: `${text}${id}` };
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
    answer = await request("GET", `/v1/spaces/${encodeURIComponent(String(args.spaceId ?? ""))}/events?${query}`);
    if (answer.ok && !Array.isArray(answer.body.items)) answer = { ok: false, line: SPACE_WORDS.notAnAnswer(200) };
    else if (answer.ok) answer = { ok: true, body: { items: answer.body.items, last: answer.body.items.at(-1)?.seq ?? args.after } };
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

/** One or a few lines an agent can act on; `--json` has the rest. */
function plainLines(action: string, body: any): string[] {
  if (action === "create_space") return [`Created space ${body.id} (seq ${body.seq}). Pass --spaceId ${body.id} to the other actions.`];
  if (action === "read_space") {
    const state = body.state ?? {};
    const steps = (state.steps ?? []).map((s: any) => `  ${s.id} ${s.status}: ${s.title}`);
    return [`${state.title}: ${state.stage}, version ${state.version}, seq ${body.seq ?? state.seq}.`, ...steps];
  }
  if (action === "my_spaces") {
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length) return ["No space is waiting for you."];
    return items.map((s: any) => `${s.id} handed by ${s.handedBy?.name ?? "?"}: ${s.title}`);
  }
  if (action === "search") {
    const items = Array.isArray(body?.items) ? body.items : [];
    if (!items.length) return ["Nothing found."];
    return items.map((m: any) => `${m.spaceId} ${m.kind} ${m.ref} (${m.spaceTitle}): ${m.snippet ?? m.label}`);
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
  return [`${body.questionId ? `Asked ${body.questionId}. ` : ""}The space is ${body.stage} (seq ${body.seq}).`];
}
