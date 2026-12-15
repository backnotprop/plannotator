/**
 * Super threads on for everyone (docs/agent-guides/inbox-super-threads.md, "The switch"): every starting combination
 * of the Routines switch (`inboxScheduledThreads`) and the Super threads switch (`experimental.super`), each on, off or
 * never set, after an update. Routines run exactly as before; Super threads are on unless turned off; the sidebar shows
 * the group in Routines' place while Super threads are on, else the Routines row while Routines are on; and the
 * start-at-login item is added only for Routines on or a super thread kept here, never for the update alone.
 */
import { expect, test } from "bun:test";
import { resolveExperimental, type PlannotatorConfig } from "@plannotator/shared/config";
import { drawnSidebarItems } from "../inbox/sidebarItems";
import { scheduledSwitch } from "./inbox-scheduled-routes";
import type { InboxLoginItem } from "./inbox-scheduled-login";
import { superKeepsLogin } from "./inbox-super-login";

const NO_ENV = {} as NodeJS.ProcessEnv;
type Saved = boolean | undefined;

async function after(routines: Saved, superSaved: Saved, opts: { kept?: boolean; platform?: NodeJS.Platform } = {}) {
  const config: PlannotatorConfig = { ...(routines === undefined ? {} : { inboxScheduledThreads: routines }), ...(superSaved === undefined ? {} : { experimental: { super: superSaved } }) };
  const superOn = resolveExperimental(config, "super", NO_ENV);
  const added: string[] = [];
  const login: InboxLoginItem = { path: null, add: async () => (added.push("add"), "added" as const), remove: async () => void added.push("remove") };
  const kept = opts.kept ? [{ triggers: [{ kind: "github" }], deleted_at: null }] : [];
  const cap = scheduledSwitch({ platform: opts.platform ?? "darwin", saved: () => config.inboxScheduledThreads as Saved, save: () => {}, login, changed: () => {}, alsoWants: superKeepsLogin(() => superOn, () => kept) });
  await cap.syncLoginAtStart();
  const drawn = drawnSidebarItems({ board: false, scheduled: cap.on(), super: superOn, reviews: false, usage: false, phone: false });
  const sidebar = drawn.has("super") ? "group" : drawn.has("scheduled") ? "Routines row" : "none";
  return { routinesRun: cap.on(), superOn, sidebar, login: added.includes("add") };
}

const ON = true, OFF = false, UNSET = undefined;
// [routines saved, super saved] → what the person has after updating, with no super thread kept on this computer.
const TABLE: [Saved, Saved, { routinesRun: boolean; superOn: boolean; sidebar: string; login: boolean }][] = [
  [ON, UNSET, { routinesRun: true, superOn: true, sidebar: "group", login: true }],
  [ON, ON, { routinesRun: true, superOn: true, sidebar: "group", login: true }],
  [ON, OFF, { routinesRun: true, superOn: false, sidebar: "Routines row", login: true }],
  [OFF, UNSET, { routinesRun: false, superOn: true, sidebar: "group", login: false }],
  [OFF, ON, { routinesRun: false, superOn: true, sidebar: "group", login: false }],
  [OFF, OFF, { routinesRun: false, superOn: false, sidebar: "none", login: false }],
  [UNSET, UNSET, { routinesRun: false, superOn: true, sidebar: "group", login: false }],
  [UNSET, ON, { routinesRun: false, superOn: true, sidebar: "group", login: false }],
  [UNSET, OFF, { routinesRun: false, superOn: false, sidebar: "none", login: false }],
];

test("every combination of the two switches after an update: routines keep running and showing, and no login item comes from the update alone", async () => {
  for (const [routines, superSaved, want] of TABLE) expect([routines, superSaved, await after(routines, superSaved)]).toEqual([routines, superSaved, want]);
});

test("a super thread kept on this computer keeps the login item while Super threads are on, whatever Routines are", async () => {
  for (const routines of [ON, OFF, UNSET]) {
    expect([routines, (await after(routines, UNSET, { kept: true })).login]).toEqual([routines, true]);
    expect([routines, (await after(routines, OFF, { kept: true })).login]).toEqual([routines, routines === true]);
  }
});

test("Windows: Super threads on, no Routines and never a login item", async () => {
  expect(await after(UNSET, UNSET, { kept: true, platform: "win32" })).toEqual({ routinesRun: false, superOn: true, sidebar: "group", login: false });
});

test("PLANNOTATOR_EXPERIMENTAL still decides either way", () => {
  expect(resolveExperimental({ experimental: { super: true } }, "super", { PLANNOTATOR_EXPERIMENTAL: "-super" } as NodeJS.ProcessEnv)).toBe(false);
  expect(resolveExperimental({ experimental: { super: false } }, "super", { PLANNOTATOR_EXPERIMENTAL: "super" } as NodeJS.ProcessEnv)).toBe(true);
  expect(resolveExperimental({}, "swarm", NO_ENV)).toBe(false);
});
