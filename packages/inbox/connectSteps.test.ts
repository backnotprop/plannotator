/**
 * The first-run screen's one next step (connectSteps.ts), on the approved
 * mock's computers: which agent comes next, what is done, what is left.
 * Plannotator's own connections always come before an agent reached through
 * MCP, and a locked tool is never offered as a step.
 */
import { expect, test } from 'bun:test';
import { CLAUDE_CODE_MOD_MIN_VERSION, INBOX_TOOL_COST, inboxToolCostText, type InboxAgentRow } from '@plannotator/core/inbox-types';
import { MCP_DONE_NOTE, MCP_WAKE_LINE, WAKE_LINE, blockedText, mcpWakeLine, mcpWakingHostsHere, wakeLine, connectPlan, connectRowOf, doneNote, laterNote, stepEyebrow, stepText, stepTitle } from './connectSteps';
import { SCENARIOS, agentsModel, missing, ready, toolOff, viaMcp } from './connectSteps.fixtures';

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

test('typical: Pi turns on first (1 of 2), OpenCode is left to install, Claude Code, Codex and Cursor are done', () => {
  const plan = connectPlan(SCENARIOS.typical());
  expect(plan.next?.id).toBe('pi');
  expect(stepEyebrow(plan)).toEqual({ label: 'Next step', count: '1 of 2' });
  expect(stepTitle(plan.next!)).toBe("Turn on Pi's Inbox tool");
  expect(stepText(plan.next!).cost).toBe(inboxToolCostText('pi'));
  expect(ids(plan.done)).toEqual(['claude-code', 'codex', 'cursor']);
  expect(ids(plan.later)).toEqual(['opencode']);
  expect(laterNote(plan.later[0]!, { skipped: false, toolEnv: null })).toBe('install');
  expect(doneNote(plan.done[0]!, { live: true, turnedOn: false })).toBe('plugin · running now');
  expect(doneNote(plan.done[1]!, { live: false, turnedOn: false })).toBe(MCP_DONE_NOTE);
});

test('Not now puts a step off: the next one comes up, the put-off one stays in Left to do as later', () => {
  const plan = connectPlan(SCENARIOS.typical(), ['pi']);
  expect(plan.next?.id).toBe('opencode');
  expect(stepEyebrow(plan).count).toBe('last one');
  expect(stepTitle(plan.next!)).toBe("Connect OpenCode with Plannotator's plugin");
  expect(ids(plan.later)).toEqual(['pi']);
  expect(laterNote(plan.later[0]!, { skipped: true, toolEnv: null })).toBe('later');
});

test('plugin missing: Claude Code installs before Pi gets its extension; Pi through MCP counts as done, without the wake; OpenCode is not here', () => {
  const plan = connectPlan(SCENARIOS.missing());
  expect(plan.next?.id).toBe('claude-code');
  expect(stepTitle(plan.next!)).toBe("Connect Claude Code with Plannotator's plugin");
  expect(ids(plan.done)).toEqual(['pi', 'codex']);
  expect(doneNote(plan.done.find((row) => row.id === 'pi')!, { live: false, turnedOn: false })).toBe(MCP_DONE_NOTE);
  // An MCP-only host and an MCP agent say the same thing: neither is woken.
  expect(doneNote(plan.done.find((row) => row.id === 'codex')!, { live: false, turnedOn: false })).toBe(MCP_DONE_NOTE);
  expect(stepText(plan.later[0]!).text).toContain('sees your replies only when it checks the Inbox');
  expect(ids(plan.later)).toEqual(['pi']);
  expect(stepTitle(plan.later[0]!)).toBe("Give Pi Plannotator's extension");
  expect(ids(plan.absent)).toEqual(['opencode']);
});

test('nothing found: no step and nothing done, the three hosts absent', () => {
  const plan = connectPlan(SCENARIOS.none());
  expect(plan.found).toEqual([]);
  expect(plan.next).toBeNull();
  expect(ids(plan.absent)).toEqual(['claude-code', 'pi', 'opencode']);
});

test('locked: a tool PLANNOTATOR_INBOX_TOOL keeps off is never a step, and says why in Left to do', () => {
  const plan = connectPlan(SCENARIOS.locked());
  expect(plan.next?.id).toBe('opencode');
  expect(stepEyebrow(plan).count).toBe('last one');
  expect(ids(plan.later)).toEqual(['claude-code', 'pi']);
  expect(laterNote(plan.later[0]!, { skipped: false, toolEnv: false })).toBe('locked by PLANNOTATOR_INBOX_TOOL=0');
});

test('MCP agents come after every Plannotator host; one the person turned off or removed is not nagged about', () => {
  const model = agentsModel({
    codex: { detected: true, reach: { kind: 'mcp', on: false, state: 'not_connected', path: null, locked: false, reason: null } },
    gemini: { detected: true, reach: { kind: 'mcp', on: false, state: 'off', path: null, locked: false, reason: null } },
    cursor: { detected: true, reach: { kind: 'mcp', on: false, state: 'removed', path: null, locked: false, reason: null } },
    cline: { detected: true, reach: { kind: 'manual', on: false, state: 'manual', path: null, locked: false, reason: "add Plannotator's Cline plugin (cline plugin install npm:@plannotator/cline), or the server in Cline's MCP settings" } },
    opencode: missing('opencode'),
    pi: toolOff(),
  });
  const plan = connectPlan(model);
  expect(ids(plan.steps)).toEqual(['pi', 'opencode', 'codex', 'cline']);
  expect(stepTitle(plan.steps[2]!)).toBe('Connect Codex');
  expect(stepTitle(plan.steps[3]!)).toBe('Connect Cline yourself');
  expect(stepText(plan.steps[3]!).text).toBe("Only you can add it here: add Plannotator's Cline plugin (cline plugin install npm:@plannotator/cline), or the server in Cline's MCP settings.");
});

// Deliberately pinned: Codex is the one agent its MCP connection alone wakes (the Inbox runs `codex queue`),
// from the version that has it; every other MCP agent still checks for replies itself.
test('Codex through MCP gets your replies back in the session by itself (Codex 0.149+); other MCP agents check themselves', () => {
  const model = agentsModel({
    codex: { detected: true, reach: { kind: 'mcp', on: false, state: 'not_connected', path: null, locked: false, reason: null } },
    gemini: { detected: true, reach: { kind: 'mcp', on: false, state: 'not_connected', path: null, locked: false, reason: null } },
  });
  const plan = connectPlan(model);
  expect(stepText(plan.steps.find((row) => row.id === 'codex')!).text).toBe(
    "Adds the Inbox's MCP server to Codex. Codex 0.149 or later: your replies arrive as a new turn on their own.",
  );
  expect(stepText(plan.steps.find((row) => row.id === 'gemini')!).text).toBe("Adds the Inbox's MCP server to Gemini CLI. Gemini CLI sees your replies when it checks the Inbox; it can't be woken.");
});

test('an older Inbox without the plugin field: the tool means the plugin is installed', () => {
  const row = { ...agentsModel({ pi: viaMcp('pi') }).agents.find((agent) => agent.id === 'pi')! };
  delete row.plugin;
  expect(connectRowOf(row)?.state).toBe('mcp-only');
  const tool = { ...agentsModel({ pi: toolOff() }).agents.find((agent) => agent.id === 'pi')! };
  delete tool.plugin;
  expect(connectRowOf(tool)?.state).toBe('tool-off');
});

test("Cline through Plannotator's plugin: a step to turn its tool on, with the cost; ready with it on, never 'MCP'", () => {
  const off = agentsModel({ cline: toolOff() }).agents.find((agent) => agent.id === 'cline')!;
  expect(connectRowOf(off)?.state).toBe('tool-off');
  expect(stepTitle(connectRowOf(off)!)).toBe("Turn on Cline's Inbox tool");
  expect(stepText(connectRowOf(off)!).cost).toBe(inboxToolCostText('cline'));
  expect(connectPlan(agentsModel({ cline: toolOff() })).next?.id).toBe('cline');
  const on = agentsModel({ cline: ready() }).agents.find((agent) => agent.id === 'cline')!;
  expect(connectRowOf(on)?.state).toBe('ready');
  expect(doneNote(connectRowOf(on)!, { live: false, turnedOn: false })).toBe('plugin');
  expect(doneNote(connectRowOf(on)!, { live: false, turnedOn: true })).toBe('next session');
});

test("DeepSeek Harness through Plannotator's plugin: ready with the tool on, a step to turn it on when off, never 'MCP'", () => {
  const off = agentsModel({ dsh: toolOff() }).agents.find((agent) => agent.id === 'dsh')!;
  expect(connectRowOf(off)?.state).toBe('tool-off');
  expect(stepTitle(connectRowOf(off)!)).toBe("Turn on DeepSeek Harness's Inbox tool");
  expect(stepText(connectRowOf(off)!).cost).toBe(inboxToolCostText('dsh'));
  expect(connectPlan(agentsModel({ dsh: toolOff() })).next?.id).toBe('dsh');
  const on = agentsModel({ dsh: ready() }).agents.find((agent) => agent.id === 'dsh')!;
  expect(connectRowOf(on)?.state).toBe('ready');
  expect(doneNote(connectRowOf(on)!, { live: false, turnedOn: false })).toBe('plugin');
  // A person turned it off: left alone, not offered as a step.
  const chosen = { ...off, tool: { on: false, locked: false, chosen_off: true } };
  expect(connectPlan({ ...agentsModel({}), agents: [chosen] }).next).toBeNull();
  // The owner's call (#2529): the first-run wake line stays main's words and names no DeepSeek Harness, here or not.
  expect(WAKE_LINE).not.toContain('DeepSeek Harness');
  expect(wakeLine(['codex'])).not.toContain('DeepSeek Harness');
});

test('the cost the screen states is the measured one', () => {
  // The size is measured; tokens depend on the model, so the window says "roughly".
  expect(inboxToolCostText('pi')).toBe(`about ${Math.round(INBOX_TOOL_COST.pi.bytes / 1000)} KB, roughly ${INBOX_TOOL_COST.pi.tokens.toLocaleString('en-US')} tokens`);
  expect(INBOX_TOOL_COST.pi.tokens).toBeGreaterThan(0);
});

test('a live session of a Plannotator host counts as connected; a tool turned off by name is left to the person', () => {
  const plan = connectPlan(SCENARIOS.missing(), [], new Set(['claude-code']));
  expect(plan.next?.id).toBe('pi');
  expect(ids(plan.done)).toEqual(['claude-code', 'pi', 'codex']);
  const model = agentsModel({ pi: { ...toolOff(), tool: { on: false, locked: false, chosen_off: true } } });
  const off = connectPlan(model);
  expect(off.next).toBeNull();
  expect(ids(off.later)).toEqual(['pi']);
  expect(laterNote(off.later[0]!, { skipped: false, toolEnv: null })).toBe('off');
});

// Found by the first-run scenario matrix (a person's `plannotator inbox` on scratch computers).

test('every tool locked off: not "All set" (blocked), and the screen says why', () => {
  const model = agentsModel({ 'claude-code': toolOff(true), pi: toolOff(true), opencode: toolOff(true) }, { tool_env: false });
  const plan = connectPlan(model);
  expect(plan.next).toBeNull();
  expect(plan.done).toEqual([]);
  expect(plan.blocked).toBe(true);
  expect(blockedText(plan, { skipped: [], toolEnv: false })).toEqual({
    text: 'PLANNOTATOR_INBOX_TOOL=0 keeps the Inbox tool off for Claude Code, Pi and OpenCode.',
    settings: false,
  });
});

test('the only agent turned off by name, or every step put off: blocked, never "All set"', () => {
  const off = connectPlan(agentsModel({ pi: { ...toolOff(), tool: { on: false, locked: false, chosen_off: true } } }));
  expect(off.blocked).toBe(true);
  expect(blockedText(off, { skipped: [], toolEnv: null })).toEqual({ text: 'You turned the Inbox tool off for Pi.', settings: true });
  const putOff = connectPlan(agentsModel({ 'claude-code': missing('claude-code') }), ['claude-code']);
  expect(putOff.blocked).toBe(true);
  expect(blockedText(putOff, { skipped: ['claude-code'], toolEnv: null }).text).toBe('You put Claude Code off for later.');
  // One agent reaching the Inbox is enough for All set.
  expect(connectPlan(agentsModel({ 'claude-code': ready(), pi: { ...toolOff(), tool: { on: false, locked: false, chosen_off: true } } })).blocked).toBe(false);
});

test('Claude Code plugin disabled (claude plugin disable): the person\'s choice, never the install step', () => {
  const plan = connectPlan(agentsModel({ 'claude-code': { ...missing('claude-code'), plugin: { installed: false, disabled: true } }, pi: missing('pi') }));
  expect(plan.next?.id).toBe('pi');
  const claude = plan.later.find((row) => row.id === 'claude-code')!;
  expect(laterNote(claude, { skipped: false, toolEnv: null })).toBe('plugin turned off');
  expect(plan.steps.some((row) => row.id === 'claude-code')).toBe(false);
});

test('Claude Code mod off: the plugin gives no tool, so it is not connected and not offered', () => {
  const row = connectRowOf({ ...agentsModel({}).agents[0]!, ...toolOff(), tool: { on: false, locked: false, mod_off: true } });
  expect(row?.state).toBe('tool-off');
  expect(row?.chosenOff).toBe(true);
  expect(laterNote(row!, { skipped: false, toolEnv: null })).toBe('Plannotator mod turned off');
  const plan = connectPlan(agentsModel({ 'claude-code': { ...toolOff(), tool: { on: false, locked: false, mod_off: true } } }));
  expect(plan.blocked).toBe(true);
  expect(blockedText(plan, { skipped: [], toolEnv: null }).text).toContain('mod is turned off');
});

test('Claude Code too old for the mod: not connected, not offered, and the reason is the version, never "mod turned off"', () => {
  // The shape GET /api/inbox/agents gives a `claude` on PATH older than the mod's floor (inbox-agents-claude-floor.test.ts).
  const reason = 'Claude Code 2.1.280 is too old (the server reason, passed through).';
  const old: Partial<InboxAgentRow> = { ...toolOff(), reach: { kind: 'tool', on: false, state: 'not_connected', path: null, locked: false, reason }, tool: { on: false, locked: false, mod_off: true } };
  const row = connectRowOf({ ...agentsModel({}).agents[0]!, ...old });
  expect(row?.state).toBe('tool-off');
  expect(row?.chosenOff).toBe(true);
  expect(laterNote(row!, { skipped: false, toolEnv: null })).toBe(`needs Claude Code ${CLAUDE_CODE_MOD_MIN_VERSION} or newer`);
  const plan = connectPlan(agentsModel({ 'claude-code': old }));
  expect(plan.steps.some((step) => step.id === 'claude-code')).toBe(false);
  const why = blockedText(plan, { skipped: [], toolEnv: null }).text;
  expect(why).toBe(reason);
  expect(why).not.toContain('mod is turned off');
});

test('OpenCode 1 on PATH: the step names the version, and the row carries it for the plugin line', () => {
  const plan = connectPlan(agentsModel({ opencode: { ...missing('opencode'), plugin: { installed: false, generation: '1' } } }));
  expect(plan.next?.generation).toBe('1');
  expect(stepText(plan.next!).text).toContain('OpenCode 1 sees your replies when it checks the Inbox');
});

test('a hand-added MCP entry still counts when the plugin is disabled or its mod off: connected (MCP), never a step', () => {
  for (const over of [{ plugin: { installed: false, disabled: true } }, { tool: { on: false, locked: false, mod_off: true }, plugin: { installed: true } }]) {
    const plan = connectPlan(agentsModel({ 'claude-code': { ...viaMcp('claude-code'), ...over } }));
    expect(plan.done.map((row) => [row.id, row.state])).toEqual([['claude-code', 'mcp']]);
    expect(plan.next).toBeNull();
    expect(plan.blocked).toBe(false);
  }
});

test('the plugin turned off by managed settings: said so, and claude plugin enable is never suggested', () => {
  const plan = connectPlan(agentsModel({ 'claude-code': { ...missing('claude-code'), plugin: { installed: false, disabled: true, managed: true } } }));
  expect(laterNote(plan.later[0]!, { skipped: false, toolEnv: null })).toBe('plugin turned off by managed settings');
  const why = blockedText(plan, { skipped: [], toolEnv: null }).text;
  expect(why).toContain("managed settings turn Plannotator's plugin off");
  expect(why).not.toContain('claude plugin enable');
});

// Deliberately pinned (owner's ask, "say plainly which agents a reply wakes"): the hosts named are exactly the ones whose
// connection wakes a session. OpenCode 1 has the tool but no wake, so the line says OpenCode 2.
test('the wake line names the hosts a reply wakes, and what other agents do instead', () => {
  expect(WAKE_LINE).toContain('Claude Code, Pi and OpenCode 2');
  expect(WAKE_LINE).toContain('the next time they check the Inbox');
  // Deliberately pinned: without Codex on this computer the lines are #2168's, word for word; Codex adds its clause only when its row is here.
  expect(WAKE_LINE).toBe("With Plannotator's connection, your replies arrive as a new turn on their own in Claude Code, Pi and OpenCode 2. Other agents see your reply the next time they check the Inbox.");
  expect(MCP_WAKE_LINE).toBe("These reach the Inbox through MCP: they see your reply the next time they check it, and can't be woken.");
  expect(wakeLine(['codex'])).toBe(
    "With Plannotator's connection, your replies arrive as a new turn on their own in Claude Code, Pi and OpenCode 2, and in Codex 0.149 or later through MCP. Other agents see your reply the next time they check the Inbox.",
  );
  expect(mcpWakeLine(['codex'])).toBe(
    "These reach the Inbox through MCP: Codex 0.149 or later gets your reply as a new turn on its own; the others see it the next time they check the Inbox, and can't be woken.",
  );
  // Qwen Code is woken from 0.24 (its trusted senders); with Codex, both are named and the verb agrees.
  expect(mcpWakeLine(['qwen'])).toBe(
    "These reach the Inbox through MCP: Qwen Code 0.24 or later gets your reply as a new turn on its own; the others see it the next time they check the Inbox, and can't be woken.",
  );
  expect(mcpWakeLine(['codex', 'qwen'])).toBe(
    "These reach the Inbox through MCP: Codex 0.149 or later and Qwen Code 0.24 or later get your reply as a new turn on their own; the others see it the next time they check the Inbox, and can't be woken.",
  );
  expect(wakeLine(['qwen'])).toContain('and in Qwen Code 0.24 or later through MCP.');
  // Only a Codex row that is on this computer counts.
  expect(mcpWakingHostsHere(SCENARIOS.typical())).toEqual(['codex']);
  expect(mcpWakingHostsHere(SCENARIOS.none())).toEqual([]);
  expect(mcpWakingHostsHere(agentsModel({ 'claude-code': ready() }))).toEqual([]);
  expect(wakeLine(mcpWakingHostsHere(agentsModel({ 'claude-code': ready() })))).toBe(WAKE_LINE);
  // T3 Code wakes through MCP but has no agent row: the first-run lines never name it, here or not.
  expect(mcpWakingHostsHere(SCENARIOS.typical())).not.toContain('t3');
  expect(WAKE_LINE).not.toContain('T3');
  expect(MCP_WAKE_LINE).not.toContain('T3');
});

test('a Connect step for an MCP agent says it is not woken (Codex 0.149+ is: the Inbox queues the reply into its thread)', () => {
  const plan = connectPlan(agentsModel({ gemini: { detected: true, reach: { kind: 'mcp', on: false, state: 'not_connected', path: null, locked: false, reason: null } } }));
  expect(plan.next?.id).toBe('gemini');
  expect(stepText(plan.next!).text).toBe("Adds the Inbox's MCP server to Gemini CLI. Gemini CLI sees your replies when it checks the Inbox; it can't be woken.");
});

test("Oh My Pi without Plannotator's extension is a one-click Connect that installs it; with it, a ready extension", () => {
  const notInstalled = { detected: true, reach: { kind: 'tool' as const, on: false, state: 'not_connected' as const, path: null, locked: false, reason: 'Turning this on runs omp plugin install @plannotator/pi-extension.' } };
  const plan = connectPlan(agentsModel({ 'oh-my-pi': notInstalled }));
  expect(plan.next?.id).toBe('oh-my-pi');
  expect(plan.next?.state).toBe('connect');
  expect(stepTitle(plan.next!)).toBe('Connect Oh My Pi');
  expect(stepText(plan.next!).text).toBe("Installs Plannotator's extension in Oh My Pi with its own plugin command. Restart Oh My Pi once; then your replies arrive as a new turn on their own.");
  const done = connectPlan(agentsModel({ 'oh-my-pi': { detected: true, reach: { kind: 'tool', on: true, state: 'connected', path: null, locked: false, reason: null } } }));
  expect(ids(done.done)).toEqual(['oh-my-pi']);
  expect(doneNote(done.done[0]!, { live: false, turnedOn: false })).toBe('extension');
  // Its tool turned off (not by name): a step with no measured cost, never a crash on a missing one.
  const off = connectPlan(agentsModel({ 'oh-my-pi': { detected: true, reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason: null } } }));
  expect(off.next?.state).toBe('tool-off');
  expect(stepText(off.next!).cost).toBeUndefined();
});

test('Oh My Pi with an extension the person pinned before its Inbox tool was on there: left to them, said why, no Connect step', () => {
  const reason = "Plannotator's extension is pinned to 0.28.60 in Oh My Pi, a version with its Inbox tool off there by default. omp plugin install @plannotator/pi-extension moves it to the newest.";
  const plan = connectPlan(agentsModel({ 'oh-my-pi': { detected: true, reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason } } }));
  expect(plan.next).toBeNull();
  expect(blockedText(plan, { skipped: [], toolEnv: null }).text).toContain("Oh My Pi has Plannotator's extension pinned to a version without the Inbox tool there (omp plugin install @plannotator/pi-extension moves it to the newest).");
});

test('Oh My Pi with a local build of the extension: left to the person, said as such, no Connect step', () => {
  const plan = connectPlan(agentsModel({ 'oh-my-pi': { detected: true, reach: { kind: 'tool', on: false, state: 'off', path: null, locked: false, reason: 'A local build is installed in Oh My Pi, left as is.' } } }));
  expect(plan.next).toBeNull();
  expect(blockedText(plan, { skipped: [], toolEnv: null }).text).toContain("Oh My Pi has a local build of Plannotator's extension, left as is; its Inbox tool is off there.");
});
