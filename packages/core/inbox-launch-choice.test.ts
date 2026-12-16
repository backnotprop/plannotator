import { describe, expect, test } from "bun:test";
import { codexThreadChoice, launchChoiceArgs, launchChoiceLine, launchChoicesReadable, launchEffortsFor, openCodeSessionModel, parseClaudeChoices, parseCodexModels, parseLaunchChoice, parseOpenCodeAgents, parseOpenCodeDefaultModel, parseOpenCodeModels, parseOmpChoices, parsePiChoices } from "./inbox-launch-choice";

// Claude Code 2.1.322's and Pi 1.5's help, as their CLIs print it (wrapped).
const CLAUDE_HELP = `  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --model <model>                       Model for the current session. Provide
                                        an alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name.
`;
const PI_HELP = `  --thinking <level>             Set thinking level: off, minimal, low, medium, high, xhigh, max
  --list-models [search]         List available models (with optional fuzzy search)`;
const PI_MODELS = `provider  model                     context  max-out  thinking  images
openai    gpt-5.5                   272K     128K     yes       yes
anthropic claude-opus-4-1           200K     32K      yes       yes
`;

// Oh My Pi 19.5.1's help (pi-utils cli.ts: `--<flag>=<value>`, padded) and `omp models --json` with every signed-in provider,
// each row with all of models-cli.ts `toModelJson`'s fields (built from its source; no real omp run): a model without
// thinking has `thinking: null`, and an embedding model is listed with `kind: "embedding"` only on `--kind`.
const OMP_HELP = `FLAGS
      --tools=<value>         Comma-separated built-in or extension tool names to enable (default: tools enabled in settings; see Built-in Tools)
      --thinking=<value>      Set thinking level: off, minimal, low, medium, high, xhigh, max, auto
      --service-tier=<value>  OpenAI service tier for this session (none omits service_tier)
`;
const ompRow = (provider: string, id: string, thinking: string[] | null) => ({
  provider,
  kind: "chat",
  id,
  selector: `${provider}/${id}`,
  name: id,
  contextWindow: 272000,
  maxTokens: 128000,
  reasoning: thinking !== null,
  thinking,
  input: ["text", "image"],
  cost: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
  pricingStatus: "known",
  compat: null,
});
const OMP_MODELS = JSON.stringify({
  models: [
    ompRow("anthropic", "claude-opus-4-1", ["low", "medium", "high", "max"]),
    ompRow("openai-codex", "gpt-5.5", ["low", "medium", "high", "xhigh"]),
    ompRow("openrouter", "meta/llama-4", null),
  ],
});

describe("model and effort at launch", () => {
  test("Oh My Pi: its --thinking help and `omp models --json` give the menus", () => {
    expect(parseOmpChoices(OMP_HELP, OMP_MODELS)).toEqual({
      models: ["anthropic/claude-opus-4-1", "openai-codex/gpt-5.5", "openrouter/meta/llama-4"],
      efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"],
      effort_word: "Thinking",
      // Off and auto with the model's own efforts, in the help's order; none for a model without thinking.
      model_efforts: {
        "anthropic/claude-opus-4-1": ["off", "low", "medium", "high", "max", "auto"],
        "openai-codex/gpt-5.5": ["off", "low", "medium", "high", "xhigh", "auto"],
        "openrouter/meta/llama-4": [],
      },
    });
    // No models list (`omp models --json` failed, or not JSON): the levels only.
    expect(parseOmpChoices(OMP_HELP, null)).toEqual({ models: [], efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"], effort_word: "Thinking" });
    expect(parseOmpChoices("", "not json").models).toEqual([]);
    // A list cut off part way (the read kept too little of it) is not JSON: no models, never some of them.
    expect(parseOmpChoices(OMP_HELP, OMP_MODELS.slice(0, OMP_MODELS.length / 2)).models).toEqual([]);
  });
  test("the arguments each agent gets, and what never reaches argv", () => {
    const cases: [string, Parameters<typeof launchChoiceArgs>[1], string[]][] = [
      ["claude-code", {}, []],
      ["claude-code", { model: "opus" }, ["--model", "opus"]],
      ["claude-code", { effort: "max" }, ["--effort", "max"]],
      ["claude-code", { model: "claude-opus-4-1[1m]", effort: "high" }, ["--model", "claude-opus-4-1[1m]", "--effort", "high"]],
      ["pi", { model: "openai/gpt-5.5", effort: "minimal" }, ["--model", "openai/gpt-5.5", "--thinking", "minimal"]],
      ["oh-my-pi", { model: "openai-codex/gpt-5.5", effort: "xhigh" }, ["--model", "openai-codex/gpt-5.5", "--thinking", "xhigh"]],
      ["codex", { model: "gpt-5.5", effort: "high" }, []],
      // A record edited by hand: a flag, a shell string or a space never become argv.
      ["claude-code", { model: "--dangerously-skip-permissions", effort: "-p" }, []],
      ["claude-code", { model: "opus; rm -rf ~", effort: "high now" }, []],
      ["claude-code", { model: "$(whoami)" }, []],
    ];
    for (const [agent, choice, args] of cases) expect(launchChoiceArgs(agent, choice), JSON.stringify([agent, choice])).toEqual(args);
  });

  test("a Send's choice: null is the default; a non-token or an unlisted level is refused with its field", () => {
    const efforts = ["low", "high", "max"];
    expect(parseLaunchChoice({}, efforts)).toEqual({});
    expect(parseLaunchChoice({ model: null, effort: null }, efforts)).toEqual({});
    expect(parseLaunchChoice({ model: "sonnet", effort: "max" }, efforts)).toEqual({ model: "sonnet", effort: "max" });
    expect(parseLaunchChoice({ effort: "ultra" }, null)).toEqual({ effort: "ultra" });
    const refused: [Record<string, unknown>, string][] = [
      [{ model: "-m" }, "model"],
      [{ model: "a b" }, "model"],
      [{ model: 42 }, "model"],
      [{ model: "" }, "model"],
      [{ effort: "ultra" }, "effort"],
      [{ effort: "--max" }, "effort"],
    ];
    for (const [raw, field] of refused) expect(() => parseLaunchChoice(raw, efforts), JSON.stringify(raw)).toThrow(expect.objectContaining({ field }));
  });

  test("the lists come from the installed CLI's help; unreadable help falls back to what 2.1.322 documents", () => {
    expect(parseClaudeChoices(CLAUDE_HELP)).toEqual({ models: ["fable", "opus", "sonnet", "opusplan"], efforts: ["low", "medium", "high", "xhigh", "max"], effort_word: "Effort" });
    expect(parseClaudeChoices(CLAUDE_HELP.replace("'sonnet'", "'sonnet', 'haiku'").replace("max)", "max, ultra)"))).toMatchObject({ models: ["fable", "opus", "sonnet", "haiku", "opusplan"], efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] });
    expect(parseClaudeChoices("Usage: claude [options]")).toEqual(parseClaudeChoices(CLAUDE_HELP));
  });

  test("opusplan is always offered for Claude Code, once, wherever its help lists it", () => {
    const once = (models: string[]) => models.filter((model) => model === "opusplan").length;
    expect(once(parseClaudeChoices(CLAUDE_HELP).models)).toBe(1);
    expect(once(parseClaudeChoices("Usage: claude [options]").models)).toBe(1);
    // A help that lists it already keeps it where the help puts it.
    expect(parseClaudeChoices(CLAUDE_HELP.replace("'opus'", "'opus', 'opusplan'")).models).toEqual(["fable", "opus", "opusplan", "sonnet"]);
    // Only Claude Code's list: Pi's and Codex's come from their own CLIs.
    expect(parsePiChoices(PI_HELP, PI_MODELS).models).not.toContain("opusplan");
    // Picked, it launches as `inboxLaunch.model: "opusplan"` in config.json does: `--model opusplan`.
    const picked = parseLaunchChoice({ model: "opusplan", effort: "high" }, parseClaudeChoices(CLAUDE_HELP).efforts);
    expect(launchChoiceArgs("claude-code", picked)).toEqual(["--model", "opusplan", "--effort", "high"]);
    expect(parsePiChoices(PI_HELP, PI_MODELS)).toEqual({ models: ["openai/gpt-5.5", "anthropic/claude-opus-4-1"], efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"], effort_word: "Thinking" });
    expect(parsePiChoices("", null).models).toEqual([]);
  });

  test("Codex: its model/list gives the models its picker shows and each one's levels; the choice goes on the thread, checked again", () => {
    const level = (reasoningEffort: string) => ({ reasoningEffort, description: "" });
    const answer = {
      data: [
        { id: "gpt-6.1-sol", hidden: false, supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"].map(level) },
        { id: "gpt-5.5", hidden: false, supportedReasoningEfforts: ["low", "medium", "high", "xhigh"].map(level) },
        { id: "internal-preview", hidden: true, supportedReasoningEfforts: [level("low")] },
        { id: "--model", hidden: false, supportedReasoningEfforts: [level("-x")] },
      ],
    };
    const lists = parseCodexModels(answer)!;
    expect(lists).toEqual({
      models: ["gpt-6.1-sol", "gpt-5.5"],
      efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      effort_word: "Effort",
      model_efforts: { "gpt-6.1-sol": ["low", "medium", "high", "xhigh", "max", "ultra"], "gpt-5.5": ["low", "medium", "high", "xhigh"] },
    });
    expect(launchEffortsFor(lists, "gpt-5.5")).toEqual(["low", "medium", "high", "xhigh"]);
    expect(launchEffortsFor(lists, undefined)).toEqual(lists.efforts);
    expect(parseCodexModels({ data: [] })).toBeNull();
    expect(parseCodexModels(null)).toBeNull();

    expect(codexThreadChoice({})).toEqual({ config: {} });
    expect(codexThreadChoice({ model: "gpt-5.5", effort: "high" })).toEqual({ model: "gpt-5.5", config: { model_reasoning_effort: "high" } });
    expect(codexThreadChoice({ model: "--oss", effort: "high now" })).toEqual({ config: {} });
  });

  test("OpenCode: its model list as provider/model with each model's variants; the session model splits at the first slash", () => {
    const answer = {
      data: [
        { providerID: "opencode", id: "flint-40b-free", enabled: true, variants: [{ id: "low" }, { id: "max" }] },
        { providerID: "openrouter", id: "anthropic/claude-opus-4.5", enabled: true, variants: [] },
        { providerID: "opencode", id: "off-model", enabled: false, variants: [] },
      ],
    };
    expect(parseOpenCodeModels(answer)).toEqual({
      models: ["opencode/flint-40b-free", "openrouter/anthropic/claude-opus-4.5"],
      efforts: ["low", "max"],
      effort_word: "Variant",
      model_efforts: { "opencode/flint-40b-free": ["low", "max"], "openrouter/anthropic/claude-opus-4.5": [] },
    });
    expect(parseOpenCodeModels({ data: [] })).toBeNull();
    expect(openCodeSessionModel("openrouter/anthropic/claude-opus-4.5", "high")).toEqual({ providerID: "openrouter", id: "anthropic/claude-opus-4.5", variant: "high" });
    expect(openCodeSessionModel("opencode/big-pickle", undefined)).toEqual({ providerID: "opencode", id: "big-pickle" });
    for (const bad of ["opus", "/x", "x/", "--model/x", undefined]) expect(openCodeSessionModel(bad, "high"), String(bad)).toBeNull();
  });

  test("OpenCode's own agents: the ones a session can start as (primary or either use, not hidden); a Send names one as `primary_agent`", () => {
    const answer = {
      data: [
        { id: "build", mode: "primary", hidden: false },
        { id: "plan", mode: "primary", hidden: false },
        { id: "general", mode: "subagent", hidden: false },
        { id: "title", mode: "primary", hidden: true },
        { id: "review", mode: "all", hidden: false },
        { id: "--bad", mode: "primary", hidden: false },
      ],
    };
    expect(parseOpenCodeAgents(answer)).toEqual(["build", "plan", "review"]);
    expect(parseOpenCodeAgents({})).toBeNull();
    expect(parseLaunchChoice({ model: "opencode/big-pickle", primary_agent: "plan" }, null)).toEqual({ model: "opencode/big-pickle", primary_agent: "plan" });
    expect(() => parseLaunchChoice({ primary_agent: "-plan" }, null)).toThrow(expect.objectContaining({ field: "primary_agent" }));
    // The start row and the compose button name it last.
    expect(launchChoiceLine({ model: "opencode/big-pickle", effort: "high", primary_agent: "plan" }, (m) => m.slice(m.indexOf("/") + 1))).toBe("big-pickle · high · plan");
    expect(launchChoiceLine({ primary_agent: "plan" })).toBe("plan");
    // Never on argv: only OpenCode reads it, on its new session.
    expect(launchChoiceArgs("claude-code", { primary_agent: "plan" })).toEqual([]);
  });
});

describe("OpenCode's default model", () => {
  test("GET /api/model/default reads as provider/model; anything else, or a name that could reach argv as a flag, is unknown", () => {
    expect(parseOpenCodeDefaultModel({ data: { providerID: "opencode", id: "big-pickle" } })).toBe("opencode/big-pickle");
    expect(parseOpenCodeDefaultModel({ data: { providerID: "vercel", id: "anthropic/claude-sonnet-4.5" } })).toBe("vercel/anthropic/claude-sonnet-4.5");
    for (const answer of [null, {}, { data: null }, { data: { providerID: "opencode" } }, { data: { providerID: "", id: "x" } }, { data: { providerID: "-x", id: "y" } }, { data: { providerID: 1, id: "y" } }]) {
      expect(parseOpenCodeDefaultModel(answer)).toBeNull();
    }
  });

  test("lists being read, or that could not be read, are never checked against: a Send then checks the token only", () => {
    const lists = { models: ["opencode/big-pickle"], efforts: [], effort_word: "Variant" };
    expect(launchChoicesReadable(lists)).toBe(lists);
    expect(launchChoicesReadable({ ...lists, models: [], unread: "timeout" as const })).toBeNull();
    expect(launchChoicesReadable({ ...lists, models: [], reading: true as const })).toBeNull();
    expect(launchChoicesReadable(null)).toBeNull();
  });
});
