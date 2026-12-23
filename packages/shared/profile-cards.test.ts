/**
 * Profile hover cards on the Bun servers' reader (packages/shared/ref-cards.ts + profile-cards.ts): the scenarios in
 * profile-cards.scenarios.ts, which the Pi mirror runs too (apps/pi-extension/server/profile-cards.test.ts).
 */
import { defineProfileCardScenarios } from "./profile-cards.scenarios";
import { createRefCards } from "./ref-cards";

defineProfileCardScenarios("bun", (options) => createRefCards(options));
