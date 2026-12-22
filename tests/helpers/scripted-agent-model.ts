/** A model endpoint for real agent CLIs with no sign-in: OpenAI chat completions and Responses, answering each Inbox item through the agent's own Inbox tool. */

type Json = Record<string, any>;
interface Tool { name: string; namespace?: string }
export interface AgentTurn { user: string; tools: Tool[]; results: string[]; model: string; effort: string | null; system: string }
type Reply = { text: string } | { call: Tool; args: Json };

const words = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n") : "";

function toolsOf(list: Json[] | undefined): Tool[] {
  return (list ?? []).flatMap((tool): Tool[] =>
    tool.type === "namespace" ? toolsOf(tool.tools).map((inner) => ({ ...inner, namespace: tool.name })) : [{ name: tool.function?.name ?? tool.name ?? tool.type }],
  );
}

function turnOf(body: Json): AgentTurn {
  const items: Json[] = body.messages ?? (typeof body.input === "string" ? [{ role: "user", content: body.input }] : body.input ?? []);
  let at = -1;
  items.forEach((item, i) => {
    if (item.role === "user" && /\(msg_[A-Z0-9]+\)|Go on where you left off/.test(words(item.content))) at = i;
  });
  const last = items.findLastIndex((item) => item.role === "user");
  const after = items.slice((at < 0 ? last : at) + 1);
  return {
    user: words(items[at < 0 ? last : at]?.content),
    tools: toolsOf(body.tools),
    results: after.filter((item) => item.role === "tool" || item.type === "function_call_output").map((item) => words(item.content ?? item.output?.content ?? item.output)),
    model: String(body.model),
    system: [body.instructions ?? "", ...items.filter((item) => item.role === "system" || item.role === "developer").map((item) => words(item.content))].join("\n"),
    effort: body.reasoning_effort ?? body.reasoning?.effort ?? null,
  };
}

const SHELL = /^(?:bash|shell|shell_command|exec_command|powershell)$/;

function replyTo(turn: AgentTurn): Reply {
  const item = /\((msg_[A-Z0-9]+)\)/.exec(turn.user)?.[1];
  const mark = turn.user.match(/\bMARK-[\w-]+/g)?.at(-1) ?? "no mark";
  if (!item) return { text: "OK." };
  const runs = turn.user.includes("RUN-A-COMMAND");
  const shell = turn.tools.find((tool) => SHELL.test(tool.name));
  if (runs && turn.results.length === 0) {
    if (!shell) return { text: `No shell tool among ${turn.tools.map((tool) => tool.name).join(", ")}` };
    const command = "echo from-the-shell > ran.txt";
    return { call: shell, args: shell.name === "exec_command" ? { cmd: command, sandbox_permissions: "require_escalated", justification: "Write a file" } : shell.name === "shell" ? { command: ["powershell.exe", "-Command", command] } : { command, description: "Write a file" } };
  }
  if (turn.results.length > (runs ? 1 : 0)) return { text: "Done." };
  const own = turn.tools.find((tool) => tool.name === "plannotator_inbox");
  const mcp = turn.tools.find((tool) => /send_message$/.test(tool.name));
  const body = `Done ${mark}`;
  const write = turn.tools.find((tool) => tool.name === "write");
  if (!own && write && turn.system.includes("xd://plannotator_inbox")) return { call: write, args: { path: "xd://plannotator_inbox", content: JSON.stringify({ action: "send_message", body, reply_to: item }) } };
  if (own) return { call: own, args: { action: "send_message", body, reply_to: item } };
  if (mcp) return { call: mcp, args: { body, reply_to: item } };
  return { text: `No Inbox tool among ${turn.tools.map((tool) => tool.name).join(", ")}` };
}

export function startScriptedAgentModel(log: (line: string) => void = () => {}) {
  const turns: AgentTurn[] = [];
  let calls = 0;
  let held: Promise<void> | null = null;
  let release = () => {};
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "scripted", object: "model" }, { id: "second", object: "model" }] });
      const chat = pathname.endsWith("/chat/completions");
      if (!chat && !pathname.endsWith("/responses")) return new Response("not found", { status: 404 });
      const turn = turnOf((await request.json()) as Json);
      turns.push(turn);
      const reply = replyTo(turn);
      const n = ++calls;
      log(`model ${n} ${turn.model} effort=${turn.effort} results=${turn.results.length} user=${JSON.stringify(turn.user.slice(0, 160))} -> ${JSON.stringify(reply).slice(0, 200)}`);
      if ("text" in reply && reply.text.startsWith("No Inbox tool")) log(`  system (${turn.system.length}): ${(turn.system.match(/.{0,200}(?:xd:|plannotator).{0,300}/gi) ?? []).slice(0, 12).join("\n  | ")}`);
      if (turn.results.length) log(`  result: ${turn.results.at(-1)!.slice(0, 300)}`);
      const wait = held && turn.user.includes("HOLD") ? held : null;
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          async start(controller) {
            const send = (event: Json, name?: string) => {
              try {
                controller.enqueue(encoder.encode(`${name ? `event: ${name}\n` : ""}data: ${JSON.stringify(event)}\n\n`));
              } catch {}
            };
            const id = `answer-${n}`;
            if (chat) {
              const part = (delta: Json, finish: string | null = null) => send({ id, object: "chat.completion.chunk", created: 1, model: "scripted", choices: [{ index: 0, delta, finish_reason: finish }] });
              part({ role: "assistant", content: "" });
              await wait;
              if ("text" in reply) part({ content: reply.text });
              else part({ tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: reply.call.name, arguments: JSON.stringify(reply.args) } }] });
              part({}, "text" in reply ? "stop" : "tool_calls");
              send({ id, object: "chat.completion.chunk", created: 1, model: "scripted", choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
            } else {
              send({ type: "response.created", response: { id } }, "response.created");
              await wait;
              const item = "text" in reply
                ? { type: "message", role: "assistant", id: `item_${n}`, content: [{ type: "output_text", text: reply.text }] }
                : { type: "function_call", id: `item_${n}`, call_id: `call_${n}`, name: reply.call.name, ...(reply.call.namespace ? { namespace: reply.call.namespace } : {}), arguments: JSON.stringify(reply.args) };
              send({ type: "response.output_item.done", output_index: 0, item }, "response.output_item.done");
              send({ type: "response.completed", response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }, "response.completed");
            }
            try {
              if (chat) controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            } catch {}
          },
        }),
        { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
      );
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    turns,
    hold() {
      held = new Promise((done) => (release = done));
    },
    release() {
      release();
      held = null;
    },
    stop() {
      release();
      server.stop(true);
    },
  };
}
