/**
 * Pi servers: profile hover cards behind `GET /api/ref` through the vendored reader (generated/ref-cards.ts and
 * generated/profile-cards.ts, from packages/shared). Same scenarios as the Bun servers
 * (packages/shared/profile-cards.scenarios.ts), so the mirror cannot drift. A scripted runner: never the real gh / glab.
 */
import { defineProfileCardScenarios } from "../../../packages/shared/profile-cards.scenarios.ts";
import { createRefCards } from "../generated/ref-cards.ts";

defineProfileCardScenarios("pi", (options) => createRefCards(options));
