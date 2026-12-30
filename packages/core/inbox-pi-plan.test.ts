/** Whose limit a Pi session uses up (inbox-pi-plan.ts). What regresses: a key billed per use said to be a plan, or a plan of unknown room said to be free. */
import { expect, test } from "bun:test";
import { piPlanWords } from "./inbox-pi-plan";

const words = (provider: string, signed_in: boolean, name = provider) => Object.values(piPlanWords({ provider, name, signed_in }));

test("one provider, a plan when signed in and billed per use with a key", () => {
  const plan = "Uses that plan, which doesn’t report its limits to Pi";
  expect(words("openai", true, "OpenAI")).toEqual(["ChatGPT plan", plan]);
  expect(words("openai", false, "OpenAI")).toEqual(["OpenAI API key", "Billed per use"]);
  expect(words("xai", true, "xAI")).toEqual(["xAI", plan]);
  // Copilot is a plan also with a token; these plans give a key of their own.
  for (const provider of ["github-copilot", "zai", "qwen-token-plan-individual-cn"]) expect(words(provider, false)[1]).toBe(plan);
  // Signed in, but to a balance.
  expect(words("openrouter", true, "OpenRouter")).toEqual(["OpenRouter", "Billed per use"]);
});

test("what is not known is not called free or a plan: a local model, or a provider of the person's own", () => {
  expect(words("llama-cpp", false, "llama.cpp")).toEqual(["llama.cpp", "No plan limits reported"]);
  expect(words("my-company", true, "My company")).toEqual(["My company", "No plan limits reported"]);
});
