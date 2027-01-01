/**
 * Linked machines in the window (docs/agent-guides/inbox-machines.md), the
 * pure half: a window routes another machine's thread through
 * `/api/inbox/m/<machine>/…` and its own through `/api/inbox/…`; nothing is
 * labelled, greyed or filtered while no machine is linked; the same folder on
 * two machines reads as two machines, not as a clash; a filter keeps one
 * machine's rows and "Hide offline machines" drops only the away ones; a held
 * answer says "Sending…" or "Will send when … is back" and never anything
 * like delivered before that machine answered (PLAN.md section 12).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { InboxListRow, InboxListSection, InboxMessageWire } from '@plannotator/core/inbox-types';
import { noteLeftBehind, withLeftBehind } from './commentSaves';
import { idsIn, InboxApiError, inboxApi, resetListReads, type MachineView, type OutboxView } from './api';
import { inboxUrl, isContested, isKnownLocal, machineOf, rememberMachine, resetMachineRoutes, setSelfMachine } from './inboxUrl';
import { pinEnds, sameMachinePins } from './pins';
import { filterMachineRows, machineCounts, machineProjectNames, machinesModel, machineTakes, outboxAfterRead, outboxLine, rowSnoozes, threadAwayLine, threadOutbox, machineNotice, snoozeBlockedBy, awayLine, trimDelivered } from './machines';

const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MAC = `ibx_01K${'0'.repeat(22)}M`;
const MINI = `ibx_01K${'0'.repeat(22)}N`;

function machine(id: string, name: string, state: MachineView['state'], extra: Partial<MachineView> = {}): MachineView {
  return { id, name, self: id === SELF, state, since: '2026-10-30T10:42:00.000Z', reason: null, version: '0.28.39', address: null, both_ways: true, waiting: 0, ...extra };
}

function row(id: string, section: InboxListSection['id'], owner?: string): InboxListRow {
  return { thread_id: id, section, project: { id: `prj_${id}`, name: 'billing-svc' }, ...(owner ? { machine: owner } : {}) } as unknown as InboxListRow;
}

function outbox(key: string, route: string, state: OutboxView['state'], extra: Partial<OutboxView> = {}): OutboxView {
  return { key, machine: MAC, route, state, queued_at: `2026-10-30T10:4${key.length % 10}:00.000Z`, settled_at: null, status: null, answer: null, notice: null, dismissed: false, words: 'Ship it', ...extra };
}

afterEach(() => resetMachineRoutes());

describe('routing', () => {
  test("another machine's ids go through its forward; this machine's and unknown ids stay local", () => {
    setSelfMachine(SELF);
    rememberMachine(['msg_01KREMOTE00000000000000001', 'thr_01KREMOTE00000000000000001'], MAC);
    // This machine's own id never becomes a forward, even when a frame names it.
    rememberMachine(['msg_01KLOCAL000000000000000001'], SELF);
    expect(machineOf('msg_01KREMOTE00000000000000001')).toBe(MAC);
    expect(machineOf('msg_01KLOCAL000000000000000001')).toBeNull();
    expect(inboxUrl('/messages/msg_01KREMOTE00000000000000001/reply', undefined, machineOf('msg_01KREMOTE00000000000000001'))).toBe(
      `/api/inbox/m/${MAC}/messages/msg_01KREMOTE00000000000000001/reply`,
    );
    expect(inboxUrl('/threads/x', 'a=1', MAC)).toBe(`/api/inbox/m/${MAC}/threads/x?a=1`);
    expect(inboxUrl('/threads/x', undefined, SELF)).toBe('/api/inbox/threads/x');
    expect(inboxUrl('/threads/x', undefined, null)).toBe('/api/inbox/threads/x');
  });
});

describe('never linked', () => {
  const sections: InboxListSection[] = [{ id: 'waiting', label: 'Waiting on you', threads: [row('a', 'waiting'), row('b', 'waiting')] }];

  test('the model is empty: no machine to label, grey or filter, and the list and names are what they were', () => {
    for (const machines of [undefined, null, [], [machine(SELF, 'Studio', 'online')]]) {
      const model = machinesModel(machines);
      expect(model.linked).toEqual([]);
      expect(model.all).toEqual([]);
      expect(model.away.size).toBe(0);
      expect(filterMachineRows(sections, model, null, true)).toBe(sections);
      expect(filterMachineRows(sections, model, MAC, false)).toBe(sections);
      const names = machineProjectNames({ projects: [{ id: 'prj_a', root: '/w/billing-svc', name: 'billing-svc' }], sidebar: [{ id: 'prj_a' }], sections: [] }, model, true);
      expect(names.get('prj_a')).toBe('billing-svc');
    }
  });
});

describe('linked', () => {
  const machines = [machine(SELF, 'Studio', 'online'), machine(MAC, 'MacBook', 'offline'), machine(MINI, 'Mini', 'online')];
  const model = machinesModel(machines);
  const sections: InboxListSection[] = [
    { id: 'waiting', label: 'Waiting on you', threads: [row('own', 'waiting'), row('mac', 'waiting', MAC), row('mini', 'waiting', MINI)] },
    { id: 'quiet', label: 'Quiet', threads: [row('mac2', 'quiet', MAC)] },
  ];
  const ids = (out: InboxListSection[]) => out.map((s) => s.threads.map((t) => t.thread_id));

  test('the same folder on two machines carries the other machine\'s name, not a clash; one machine\'s list drops it', () => {
    const projects = [
      { id: 'prj_own', root: '/work/billing-svc', name: 'billing-svc' },
      { id: 'prj_mac', root: '/work/billing-svc', name: 'billing-svc', machine: MAC },
    ];
    const labelled = machineProjectNames({ projects, sidebar: projects, sections: [] }, model, true);
    expect(labelled.get('prj_own')).toBe('billing-svc');
    expect(labelled.get('prj_mac')).toBe('billing-svc · MacBook');
    expect(machineProjectNames({ projects, sidebar: projects, sections: [] }, model, false).get('prj_mac')).toBe('billing-svc');
  });

  test('Computer names on projects on (the default): every other machine\'s project carries its machine, as before the switch', () => {
    const projects = [
      { id: 'prj_own', root: '/work/api', name: 'api' },
      { id: 'prj_mac', root: '/work/api', name: 'api', machine: MAC },
      { id: 'prj_named', root: '/work/tools', name: 'tools', display_name: 'Build tools', machine: MINI },
      { id: 'prj_fern', root: '/work/fern-api', name: 'fern-api', machine: MAC },
      { id: 'prj_harbor', root: '/work/harbor', name: 'harbor' },
    ];
    const input = { projects, sidebar: projects, sections: [] };
    const want = { prj_own: 'api', prj_mac: 'api · MacBook', prj_named: 'Build tools · Mini', prj_fern: 'fern-api · MacBook', prj_harbor: 'harbor' };
    expect(Object.fromEntries(machineProjectNames(input, model, true))).toEqual(want);
    expect(Object.fromEntries(machineProjectNames(input, model, true, false))).toEqual(want);
    // One machine's list (a machine filter) still drops the machine, on or off.
    expect(machineProjectNames(input, model, false).get('prj_fern')).toBe('fern-api');
    expect(machineProjectNames(input, model, false, true).get('prj_mac')).toBe('api');
  });

  test("off: a name only one project has reads bare, a renamed one too; one two projects share keeps each other machine's name", () => {
    const projects = [
      { id: 'prj_own', root: '/work/api', name: 'api' },
      { id: 'prj_mac', root: '/work/api', name: 'api', machine: MAC },
      { id: 'prj_named', root: '/work/tools', name: 'tools', display_name: 'Build tools', machine: MINI },
      { id: 'prj_fern', root: '/work/fern-api', name: 'fern-api', machine: MAC },
    ];
    const names = machineProjectNames({ projects, sidebar: projects, sections: [] }, model, true, true);
    expect(names.get('prj_named')).toBe('Build tools');
    expect(names.get('prj_fern')).toBe('fern-api');
    expect(names.get('prj_own')).toBe('api');
    expect(names.get('prj_mac')).toBe('api · MacBook');
    expect(projects[2]!.machine).toBe(MINI);
  });

  test('off: one name on two other machines: both keep their machine', () => {
    const projects = [
      { id: 'prj_mac', root: '/work/fern-api', name: 'fern-api', machine: MAC },
      { id: 'prj_mini', root: '/srv/fern-api', name: 'fern-api', machine: MINI },
    ];
    const names = machineProjectNames({ projects, sidebar: projects, sections: [] }, model, true, true);
    expect([names.get('prj_mac'), names.get('prj_mini')]).toEqual(['fern-api · MacBook', 'fern-api · Mini']);
  });

  test('off: one name in two folders of one machine reads its parent folders, as before, and no machine', () => {
    const projects = [
      { id: 'prj_work', root: '/work/api', name: 'api', machine: MAC },
      { id: 'prj_srv', root: '/srv/api', name: 'api', machine: MAC },
    ];
    const names = machineProjectNames({ projects, sidebar: projects, sections: [] }, model, true, true);
    expect([names.get('prj_work'), names.get('prj_srv')]).toEqual(['work/api', 'srv/api']);
  });

  test('off, two on this machine and one on another: the other keeps its machine beside the folders that tell ours apart', () => {
    const projects = [
      { id: 'prj_work', root: '/work/api', name: 'api' },
      { id: 'prj_srv', root: '/srv/api', name: 'api' },
      { id: 'prj_mac', root: '/home/api', name: 'api', machine: MAC },
    ];
    const names = machineProjectNames({ projects, sidebar: projects, sections: [] }, model, true, true);
    expect([names.get('prj_work'), names.get('prj_srv'), names.get('prj_mac')]).toEqual(['work/api', 'srv/api', 'api · MacBook']);
  });

  test('off, one linked machine: its projects read bare until a second project of that name shows, then it comes back', () => {
    const one = machinesModel([machine(SELF, 'Studio', 'online'), machine(MAC, 'Laptop', 'online')]);
    const theirs = { id: 'prj_mac', root: '/work/fern-api', name: 'fern-api', machine: MAC };
    const ours = { id: 'prj_own', root: '/code/fern-api', name: 'fern-api' };
    // Ours is known but not on screen (no sidebar entry, no row): no clash yet.
    expect(machineProjectNames({ projects: [theirs, ours], sidebar: [theirs], sections: [] }, one, true, true).get('prj_mac')).toBe('fern-api');
    const later = machineProjectNames({ projects: [theirs, ours], sidebar: [theirs, ours], sections: [] }, one, true, true);
    expect([later.get('prj_mac'), later.get('prj_own')]).toEqual(['fern-api · Laptop', 'fern-api']);
  });

  test('off: names that differ only in case are the same name, as a folder clash reads them', () => {
    const projects = [
      { id: 'prj_own', root: '/work/fern-api', name: 'fern-api' },
      { id: 'prj_mac', root: '/work/Fern-API', name: 'Fern-API', machine: MAC },
    ];
    const names = machineProjectNames({ projects, sidebar: projects, sections: [] }, model, true, true);
    expect([names.get('prj_own'), names.get('prj_mac')]).toEqual(['fern-api', 'Fern-API · MacBook']);
  });

  test('a machine filter keeps its rows (this machine: rows with no machine); Hide offline machines drops only the away ones', () => {
    expect(model.away).toEqual(new Set([MAC]));
    expect(ids(filterMachineRows(sections, model, MAC, false))).toEqual([['mac'], ['mac2']]);
    expect(ids(filterMachineRows(sections, model, SELF, false))).toEqual([['own'], []]);
    expect(ids(filterMachineRows(sections, model, null, true))).toEqual([['own', 'mini'], []]);
    expect(ids(filterMachineRows(sections, model, null, false))).toEqual([['own', 'mac', 'mini'], ['mac2']]);
    // The sidebar counts what waits on the person per machine, as Projects counts do.
    expect(machineCounts(sections, model)).toEqual(new Map([[SELF, 1], [MAC, 1], [MINI, 1]]));
  });

  test("an away machine's thread that cannot open says so; one that is there says nothing", () => {
    expect(threadAwayLine(machines[1])).toStartWith('MacBook asleep since ');
    expect(threadAwayLine(machines[1])).toEndWith('This thread opens when it is back.');
    expect(threadAwayLine(machine(MAC, 'MacBook', 'needs_update'))).toBe('Update Plannotator on MacBook to see its threads here.');
    expect(threadAwayLine(machines[2])).toBeNull();
    expect(threadAwayLine(undefined)).toBeNull();
  });

  test("Snooze is offered on this machine's rows, and on a linked machine's only when its Inbox keeps snoozes", () => {
    const keeps = machinesModel([machine(SELF, 'Studio', 'online'), machine(MAC, 'MacBook', 'online', { snoozes: true }), machine(MINI, 'Mini', 'online', { snoozes: false })]);
    expect(rowSnoozes(row('own', 'waiting'), keeps)).toBe(true);
    expect(rowSnoozes(row('mac', 'waiting', MAC), keeps)).toBe(true);
    // Mini runs an older Inbox (its list said nothing), and the model above is one whose views name no `snoozes` at all.
    expect(rowSnoozes(row('mini', 'waiting', MINI), keeps)).toBe(false);
    expect(rowSnoozes(row('mini', 'waiting', MINI), model)).toBe(false);
    expect(rowSnoozes(row('own', 'waiting'), model)).toBe(true);
  });
});

describe('marks on a linked machine (approval "inbox-linked-marks")', () => {
  test("Star is offered on this machine's rows, and on a linked machine's only when its list says it takes stars", () => {
    const model = machinesModel([machine(SELF, 'Studio', 'online'), machine(MAC, 'MacBook', 'online', { marks: ['star'] }), machine(MINI, 'Mini', 'online')]);
    expect(machineTakes(row('own', 'waiting'), model, 'star')).toBe(true);
    expect(machineTakes(row('own', 'waiting', SELF), model, 'star')).toBe(true);
    expect(machineTakes(row('mac', 'waiting', MAC), model, 'star')).toBe(true);
    // Mini runs an Inbox from before marks: its list names none.
    expect(machineTakes(row('mini', 'waiting', MINI), model, 'star')).toBe(false);
  });

  test("a move and an Undo stay among one machine's stars, whose ends stop a move", () => {
    const pins = [row('a', 'waiting', SELF), row('b', 'waiting', SELF), row('c', 'waiting', MAC), row('d', 'waiting', MAC)];
    expect(sameMachinePins(pins, pins[2]!).map((p) => p.thread_id)).toEqual(['c', 'd']);
    expect(sameMachinePins(pins, pins[0]!).map((p) => p.thread_id)).toEqual(['a', 'b']);
    expect([0, 1, 2, 3].map((i) => pinEnds(pins, i))).toEqual([
      { first: true, last: false },
      { first: false, last: true },
      { first: true, last: false },
      { first: false, last: true },
    ]);
  });
});

describe('held answers', () => {
  const asleep = machine(MAC, 'MacBook', 'offline');
  const online = machine(MAC, 'MacBook', 'online');

  test('waiting reads "Sending to …" while it is there and "Will send when … is back" while it sleeps; a delivered one says nothing', () => {
    const held = outbox('k1', 'messages/msg_1/reply', 'queued');
    expect(outboxLine(held, asleep)).toEqual({ tone: 'waiting', text: 'Will send when MacBook is back' });
    expect(outboxLine(outbox('k1', 'messages/msg_1/reply', 'sending'), online)).toEqual({ tone: 'waiting', text: 'Sending to MacBook…' });
    expect(outboxLine(outbox('k1', 'messages/msg_1/reply', 'delivered'), online)).toBeNull();
    // A comment still held for that computer stayed behind: the reply's line says so, waiting and once it went.
    noteLeftBehind('k1', 1);
    expect(outboxLine(outbox('k1', 'messages/msg_1/reply', 'sending'), online)!.text).toBe('Sending to MacBook… · 1 comment waits for your next reply');
    noteLeftBehind('k1', 2);
    expect(withLeftBehind('k1', 'Delivered to Codex.')).toBe('Delivered to Codex · 2 comments wait for your next reply');
    noteLeftBehind('k1', 0);
    expect(withLeftBehind('k1', 'Delivered to Codex.')).toBe('Delivered to Codex.');
    for (const state of ['queued', 'sending'] as const) {
      for (const m of [asleep, online]) expect(outboxLine(outbox('k', 'messages/msg_1/reply', state), m)!.text).not.toMatch(/deliver/i);
    }
  });

  test('a write that did not land says why, until dismissed', () => {
    const refused = outbox('k2', 'messages/msg_1/reply', 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { error: 'The question was already answered.' } });
    expect(outboxLine(refused, online)).toEqual({ tone: 'failed', text: 'Not delivered: The question was already answered.' });
    expect(outboxLine({ ...refused, notice: { kind: 'may_have_been_delivered', at: 'x' } }, online)!.text).toBe('May have been delivered. Check on MacBook.');
    expect(outboxLine({ ...refused, dismissed: true }, online)).toBeNull();
  });

  // The owner's report (2026-12-10): Take back on a reply the other computer's agent already had read "Not delivered:
  // The agent already has this message." A refusal that says it was delivered is no failure: no notice at all.
  test('a take-back or Send now refused because the agent already has it says nothing, never "Not delivered"', () => {
    for (const [route, code, error] of [
      ['messages/msg_1/take-back', 'agent_has_it', 'The agent already has this message.'],
      ['messages/msg_1/send-now', 'already_delivered', 'This message was already delivered.'],
    ] as const) {
      const refused = outbox('k4', route, 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { error, code } });
      expect(outboxLine(refused, online)).toBeNull();
    }
    // Any other refusal of a take-back still says why.
    const other = outbox('k5', 'messages/msg_1/take-back', 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { error: 'Only a message of words and files can be taken back.', code: 'cannot_take_back' } });
    expect(outboxLine(other, online)!.text).toBe('Not delivered: Only a message of words and files can be taken back.');
    // Another write refused with the same code (Send to another session, the target session already took it) keeps its notice.
    const moved = outbox('k6', 'messages/msg_1/to', 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { error: 'That session already took this message.', code: 'already_delivered' } });
    expect(outboxLine(moved, online)!.text).toBe('Not delivered: That session already took this message.');
  });

  test('a held cell comment that an older computer refused as a comment on a download says it plainly', () => {
    const answer = { error: 'annotation: revenue.xlsx is offered as a download; it takes no annotations.', code: 'annotation_not_allowed', field: 'attachment_id' };
    const refused = outbox('k7', 'annotations', 'refused', { notice: { kind: 'refused', at: 'x' }, answer });
    expect(outboxLine(refused, online)!.text).toBe("Not delivered: That computer's Inbox is too old to take comments on spreadsheets. Update Plannotator there.");
    // The same refusal on any other file keeps its own words.
    const pdf = outbox('k8', 'annotations', 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { ...answer, error: 'annotation: spec.pdf is offered as a download; it takes no annotations.' } });
    expect(outboxLine(pdf, online)!.text).toBe('Not delivered: annotation: spec.pdf is offered as a download; it takes no annotations.');
  });

  test("a refusal about a question or action item says its own words, never an id, whatever the other computer's version wrote", () => {
    const refused = (route: string, answer: Record<string, unknown>) => outbox('k7', route, 'refused', { notice: { kind: 'refused', at: 'x' }, answer });
    const ask = refused('messages/msg_1/picks', { error: 'Question q-ffa3359b no longer applies (msg_01MAG9KQEPCYRRJFV9PCFRAN5Q); it can no longer be answered.', code: 'question_superseded', key: 'q-ffa3359b' });
    const item = refused('messages/msg_1/actions/a-7ae106ee', { error: 'Action item a-7ae106ee is superseded: it can no longer be marked.', code: 'action_closed', key: 'a-7ae106ee', state: 'superseded' });
    const messages = [{ id: 'msg_1', questions: [{ key: 'q-ffa3359b', prompt: 'When should `it` give up?' }, { key: 'a-7ae106ee', prompt: 'Turn on the alert for failed webhooks' }] }] as unknown as InboxMessageWire[];
    expect(outboxLine(ask, online, messages)!.text).toBe('Not delivered: “When should it give up?” no longer applies.');
    expect(outboxLine(item, online, messages)!.text).toBe('Not delivered: “Turn on the alert for failed webhooks” no longer applies.');
    expect(outboxLine(ask, online)!.text).toBe('Not delivered: That question no longer applies.');
    expect(outboxLine(item, online)!.text).toBe('Not delivered: That action item no longer applies.');
    const gone = refused('messages/msg_1/look', { error: 'No message msg_01MAG9KQEPCYRRJFV9PCFRAN5Q.', code: 'message_not_found' });
    expect(outboxLine(gone, online, messages)!.text).toBe('Not delivered: That message is no longer there.');
  });

  test('a pick refused because the question changed reads the approved line, by its code', () => {
    const laptop = machine(MAC, 'Laptop', 'online');
    const raw = 'Question q-4a7b0c1e changed since you read it (revision 1).';
    const changed = outbox('k3', 'messages/msg_harbor/answers', 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { error: raw, code: 'question_revision_conflict', current_revision: 1 } });
    expect(outboxLine(changed, laptop)).toEqual({ tone: 'failed', text: 'Not sent. This question changed after you opened it.' });
    expect(outboxLine(changed, laptop)!.text).not.toMatch(/q-4a7b0c1e|revision/);
    // A code this window does not know: that there was a refusal, never the id in its words.
    const other = { ...changed, answer: { error: raw, code: 'question_answered' } };
    expect(outboxLine(other, laptop)).toEqual({ tone: 'failed', text: 'Not delivered: Laptop refused it.' });
    expect(outboxLine({ ...changed, dismissed: true }, laptop)).toBeNull();
  });

  test('a Send whose question was already sent on that machine reads the same line, never the question key', () => {
    const laptop = machine(MAC, 'Laptop', 'online');
    const sent = outbox('k4', 'messages/msg_harbor/reply', 'refused', { notice: { kind: 'refused', at: 'x' }, answer: { error: 'The answer to q-4a7b0c1e was already sent.', code: 'question_already_sent' } });
    expect(outboxLine(sent, laptop)).toEqual({ tone: 'failed', text: 'Not sent. This question changed after you opened it.' });
  });

  test("a thread shows its own held words and failures, oldest first; not other threads', not a delivered one, not a read mark", () => {
    const entries = new Map<string, OutboxView>(
      [
        outbox('k-reply', 'messages/msg_1/reply', 'queued', { queued_at: '2026-10-30T10:45:00.000Z' }),
        outbox('k-msg', 'threads/thr_1/message', 'sending', { queued_at: '2026-10-30T10:44:00.000Z' }),
        outbox('k-read', 'threads/thr_1/read', 'queued'),
        outbox('k-done', 'messages/msg_1/reask', 'delivered'),
        outbox('k-other', 'messages/msg_9/reply', 'queued'),
        outbox('k-fail', 'messages/msg_1/reply', 'refused', { notice: { kind: 'refused', at: 'x' }, queued_at: '2026-10-30T10:40:00.000Z' }),
      ].map((e) => [e.key, e]),
    );
    const shown = threadOutbox(entries, { thread_id: 'thr_1', messages: [{ id: 'msg_1' }] });
    expect(shown.map((e) => e.key)).toEqual(['k-fail', 'k-msg', 'k-reply']);
  });
});

describe('held answers by state', () => {
  test('connecting is on its way, out of date waits for an update; none says delivered', () => {
    const held = outbox('k', 'messages/msg_1/reply', 'queued');
    expect(outboxLine(held, machine(MAC, 'MacBook', 'connecting'))!.text).toBe('Sending to MacBook…');
    expect(outboxLine(held, machine(MAC, 'MacBook', 'needs_update'))!.text).toBe('Will send when MacBook is updated');
    for (const state of ['connecting', 'needs_update', 'revoked', 'offline', 'online'] as const) {
      expect(outboxLine(held, machine(MAC, 'MacBook', state))!.text).not.toMatch(/deliver/i);
    }
  });

  test('a held answer the window tied to its thread shows while the thread cannot be read (no messages yet), and only there', () => {
    const entries = new Map<string, OutboxView>(
      [outbox('k-mine', 'messages/msg_1/reply', 'queued', { thread: 'thr_1' }), outbox('k-other', 'messages/msg_9/reply', 'queued', { thread: 'thr_9' })].map((e) => [e.key, e]),
    );
    expect(threadOutbox(entries, { thread_id: 'thr_1', messages: [] }).map((e) => e.key)).toEqual(['k-mine']);
  });
});

describe("thread ids: a linked machine never takes over this machine's", () => {
  const LOCAL = 'thr_01KLOCAL00000000000000001';
  const REMOTE = 'thr_01KREMOTE0000000000000001';
  const LOCAL_PROJECT = 'prj_01KLOCAL00000000000000001';
  const REMOTE_PROJECT = 'prj_01KREMOTE0000000000000001';
  const listModel = {
    self: SELF,
    sections: [
      {
        id: 'needs_you',
        threads: [
          { thread_id: LOCAL, section: 'needs_you', project: { id: LOCAL_PROJECT, name: 'billing-svc' } },
          // MacBook sends a row with this machine's own thread id, and one of its own.
          { thread_id: LOCAL, section: 'needs_you', project: { id: REMOTE_PROJECT, name: 'billing-svc' }, machine: MAC },
          { thread_id: REMOTE, section: 'needs_you', project: { id: REMOTE_PROJECT, name: 'billing-svc' }, machine: MAC },
        ],
      },
    ],
    projects: [
      { id: LOCAL_PROJECT, name: 'billing-svc' },
      { id: REMOTE_PROJECT, name: 'billing-svc', machine: MAC },
    ],
    machines: [],
  };

  /** The window's fetch, answered by `answer` for the time of `run`; every URL it asked, in order. */
  async function withFetch(answer: (url: string) => Response, run: () => Promise<unknown>): Promise<string[]> {
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return answer(String(input));
    }) as unknown as typeof fetch;
    try {
      await run().catch(() => {});
    } finally {
      globalThis.fetch = realFetch;
    }
    return asked;
  }
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const listOf = (rows: Record<string, unknown>[]) => ({ self: SELF, sections: [{ id: 'needs_you', threads: rows }], projects: [], machines: [] });
  const ROW = (thread: string, owner?: string, extra: Record<string, unknown> = {}) => ({
    thread_id: thread,
    section: 'needs_you',
    project: { id: owner ? REMOTE_PROJECT : LOCAL_PROJECT, name: 'billing-svc' },
    ...(owner ? { machine: owner } : {}),
    ...extra,
  });

  test('a fresh tab learns the owner of the thread and its messages from the first read, before any list', async () => {
    const message = 'msg_01KREMOTE0000000000000002';
    const asked = await withFetch((url) => {
      const remote = url.includes(REMOTE);
      const response = json({ thread: { thread_id: remote ? REMOTE : LOCAL, messages: remote ? [{ id: message, body: 'Ready' }] : [] }, cursor: 1 });
      if (remote) response.headers.set('X-Plannotator-Thread-Owner', MAC);
      return response;
    }, async () => {
      for (const id of [REMOTE, LOCAL, REMOTE, LOCAL]) await inboxApi.thread(id);
    });
    expect(asked).toEqual([`/api/inbox/threads/${REMOTE}?machines=1`, `/api/inbox/threads/${LOCAL}?machines=1`, `/api/inbox/m/${MAC}/threads/${REMOTE}`, `/api/inbox/threads/${LOCAL}`]);
    expect(machineOf(message)).toBe(MAC);
    expect(isKnownLocal(REMOTE)).toBe(false);
    expect(isKnownLocal(LOCAL)).toBe(true);
  });

  test("a chat opened cold, with or without only its newest messages, belongs to the machine that owns it: a linked one's stays there, this one's stays here", async () => {
    for (const options of [undefined, { newest: 24 } as const]) {
      for (const [thread, owner] of [[REMOTE, MAC], [LOCAL, null]] as const) {
        resetMachineRoutes();
        const message = `msg_01K${thread === REMOTE ? 'REMOTE' : 'LOCAL0'}000000000000000009`;
        const asked = await withFetch(() => {
          const response = json({ thread: { thread_id: thread, messages: [{ id: message, body: 'Ready' }] }, cursor: 1 });
          if (owner) response.headers.set('X-Plannotator-Thread-Owner', owner);
          return response;
        }, () => inboxApi.thread(thread, undefined, undefined, options));
        const label = `${owner ? 'linked' : 'own'} ${options ? 'newest=24' : 'whole'}`;
        expect(asked, label).toEqual([`/api/inbox/threads/${thread}?machines=1${options ? '&newest=24' : ''}`]);
        expect(machineOf(thread), label).toBe(owner);
        expect(machineOf(message), label).toBe(owner);
        expect(isKnownLocal(message), label).toBe(!owner);
      }
    }
  });

  test('a linked chat and its workers still open there when their agents arrive outside the sidebar group', async () => {
    const archived = 'msg_01KARCHIVED00000000000001';
    const held = 'msg_01KHELD000000000000000001';
    const model = {
      ...listOf([ROW(REMOTE, MAC)]),
      projects: [{ id: REMOTE_PROJECT, name: 'billing-svc', machine: MAC }],
      coordinator_rows: [ROW(archived, MAC)],
      agents: [{ agents: [] }, { machine: MAC, agents: [] }],
      agents_more: {
        [`${MAC}\nagent-1`]: { id: 'agent-1', first_thread: { id: REMOTE }, project: { id: REMOTE_PROJECT } },
        '\nagent-2': { id: 'agent-2', first_thread: { id: held } },
      },
    };
    await withFetch(() => json(model), () => inboxApi.list());
    expect(machineOf(REMOTE)).toBe(MAC);
    expect(machineOf(REMOTE_PROJECT)).toBe(MAC);
    expect(machineOf(archived)).toBe(MAC);
    // A first thread in the local group still belongs here, even if another machine later claims it.
    rememberMachine([held], MAC);
    expect(machineOf(held)).toBeNull();
  });

  test("a ranked thread of a linked machine stays that machine's: the ranking names no machine", async () => {
    const model = { ...listOf([ROW(REMOTE, MAC)]), ranking: [{ thread_id: REMOTE, blocks: [], blocked_by: [] }] };
    await withFetch(() => json(model), () => inboxApi.list());
    expect(machineOf(REMOTE)).toBe(MAC);
  });

  test('a list read as changes teaches the same routes and rows as whole lists: a row changed, came, left, and a new list', async () => {
    const [CAME, CAME_FAR, PICKED] = ['thr_01KCAME00000000000000001', 'thr_01KCAMEFAR000000000000001', 'att_01KPICKED0000000000000001'];
    const FAR_PROJECT = { project: { id: 'prj_01KFAR00000000000000000001', name: 'far' } };
    // Two rows the window mends (no last_at; tags that are no list), so a row it kept is compared too.
    const start = [ROW(LOCAL, undefined, { last_at: null }), ROW(REMOTE, MAC, { tags: 5 })];
    const changed = ROW(LOCAL, undefined, { subject: 'Changed', latest_message: { attachment_id: PICKED } });
    const steps = [start, [changed, start[1]!], [ROW(CAME), changed, start[1]!, ROW(CAME_FAR, MAC, FAR_PROJECT)], [ROW(CAME), start[1]!], [ROW(CAME_FAR, MINI), ROW(LOCAL)]];
    const ids = [LOCAL, REMOTE, CAME, CAME_FAR, PICKED, LOCAL_PROJECT, REMOTE_PROJECT, FAR_PROJECT.project.id];
    const run = async (delta: boolean) => {
      resetMachineRoutes();
      resetListReads();
      const seen: unknown[] = [];
      for (const [at, rows] of steps.entries()) {
        const whole = { ...listOf(rows), list_version: `v${at}` };
        const before = new Set((steps[at - 1] ?? []).map((row) => JSON.stringify(row)));
        const { sections, ...rest } = whole;
        // The last step is a whole new list to both.
        const answer = delta && at > 0 && at < steps.length - 1 ? { ...rest, delta: { since: `v${at - 1}`, rows: rows.filter((row) => !before.has(JSON.stringify(row))), sections: sections.map((section) => ({ ...section, threads: section.threads.map((row) => row.thread_id) })), lists: {} } } : whole;
        let model!: Awaited<ReturnType<typeof inboxApi.list>>;
        await withFetch(() => json(answer), async () => void (model = await inboxApi.list()));
        seen.push({ rows: model.sections, routes: ids.map((id) => [id, machineOf(id), isKnownLocal(id), isContested(id)]) });
      }
      return seen;
    };
    const asChanges = await run(true);
    expect(asChanges).toEqual(await run(false));
    // The last list's other machine claims a thread MacBook had: the steps do reach every kind of answer.
    expect(isContested(CAME_FAR)).toBe(true);
    expect(isKnownLocal(PICKED)).toBe(true);
  });

  test('a peer listing a local active id: the id stays local, and no later answer or frame from a linked machine claims it', async () => {
    await withFetch(() => json(listModel), () => inboxApi.list());
    expect(machineOf(LOCAL)).toBeNull();
    expect(machineOf(LOCAL_PROJECT)).toBeNull();
    expect(machineOf(REMOTE)).toBe(MAC);
    rememberMachine([LOCAL], MAC);
    rememberMachine([LOCAL], MINI);
    expect(machineOf(LOCAL)).toBeNull();
    expect(inboxUrl(`/threads/${LOCAL}/read`, undefined, machineOf(LOCAL))).toBe(`/api/inbox/threads/${LOCAL}/read`);
  });

  test("a peer listing a local archived id: the archived list made it local, so an unarchive or a reply stays here", async () => {
    const ARCHIVED = 'thr_01KARCHIVED00000000000001';
    await withFetch(() => json({ threads: [{ thread_id: ARCHIVED, project: { id: LOCAL_PROJECT } }], total: 1 }), () => inboxApi.archived());
    await withFetch(() => json(listOf([ROW(ARCHIVED, MAC)])), () => inboxApi.list());
    expect(machineOf(ARCHIVED)).toBeNull();
  });

  test('a peer listing a local pinned id (a pinned row of this machine, a pin-only one included) cannot take it', async () => {
    const PINNED = 'thr_01KPINNED000000000000001';
    // This machine's pinned row and MacBook's copy of it, in either order in the same list.
    await withFetch(() => json(listOf([ROW(PINNED, MAC), ROW(PINNED, undefined, { pinned_at: '2026-10-30T10:00:00.000Z' })])), () => inboxApi.list());
    expect(machineOf(PINNED)).toBeNull();
  });

  test("a star, its order and its Undo go to the machine that owns the thread, keyed; this machine's stay here", async () => {
    await withFetch(() => json(listOf([ROW(LOCAL), ROW(REMOTE, MAC)])), () => inboxApi.list());
    const bodies: Record<string, unknown>[] = [];
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push(String(input));
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      return json({ pins: [] });
    }) as unknown as typeof fetch;
    try {
      await inboxApi.pin(REMOTE, true);
      await inboxApi.pinOrder([REMOTE]);
      await inboxApi.pinRestore({ thread_id: REMOTE, index: 0, pinned_at: '2026-11-12T10:00:00.000Z' });
      await inboxApi.pin(LOCAL, true);
      await inboxApi.pinOrder([LOCAL]);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(asked).toEqual([`/api/inbox/m/${MAC}/threads/${REMOTE}/pin`, `/api/inbox/m/${MAC}/pins`, `/api/inbox/m/${MAC}/pins`, `/api/inbox/threads/${LOCAL}/pin`, '/api/inbox/pins']);
    expect(bodies.slice(0, 3).every((body) => typeof body.idempotency_key === 'string')).toBe(true);
    expect(bodies.slice(3).some((body) => 'idempotency_key' in body)).toBe(false);
  });

  test("another machine's starred row teaches its owner, even when no section lists it (archived there)", async () => {
    await withFetch(() => json({ ...listOf([ROW(LOCAL)]), pins: [ROW(REMOTE, MAC)] }), () => inboxApi.list());
    expect(machineOf(REMOTE)).toBe(MAC);
  });

  test('a peer event naming a local message id, then Send now from the row: it goes to this Inbox', async () => {
    const MESSAGE = 'msg_01KLOCALDELIVERY000000001';
    // The list row carries its delivery's message id: local, though its thread was never opened here.
    await withFetch(() => json(listOf([ROW(LOCAL, undefined, { delivery: { message_id: MESSAGE, state: 'queued' } })])), () => inboxApi.list());
    rememberMachine([MESSAGE], MAC);
    expect(machineOf(MESSAGE)).toBeNull();
    const asked = await withFetch(() => json({ ok: true }), () => inboxApi.sendNow(MESSAGE));
    expect(asked).toEqual([`/api/inbox/messages/${MESSAGE}/send-now`]);
  });

  test("a kept compose draft naming another machine's project leaves that project on its machine", async () => {
    await withFetch(() => json({ ...listOf([ROW(REMOTE, MAC)]), projects: [{ id: REMOTE_PROJECT, name: 'billing-svc', machine: MAC }] }), () => inboxApi.list());
    expect(machineOf(REMOTE_PROJECT)).toBe(MAC);
    // This Inbox's drafts answer echoes the project the draft was written for: not a record of this Inbox.
    await withFetch(
      () => json({ serverSession: 'srv', drafts: [{ id: 'drf_1', project: { id: REMOTE_PROJECT, name: 'billing-svc' }, body: 'hi' }] }),
      () => inboxApi.drafts(),
    );
    expect(machineOf(REMOTE_PROJECT)).toBe(MAC);
    const asked = await withFetch(() => json({ read: [] }), () => inboxApi.markProjectRead(REMOTE_PROJECT, 'b1'));
    expect(asked).toEqual([`/api/inbox/m/${MAC}/projects/${REMOTE_PROJECT}/read`]);
  });

  test('saving and reading a reply draft leave a mentioned thread on its own machine', async () => {
    const reply = 'msg_01K00000000000000000000001';
    const target = 'msg_01K00000000000000000000002';
    const mention = { thread_id: target, title: 'Notes', label: 'Notes', at: 0, project: 'billing-svc', machine: MINI };
    await withFetch(() => json(listOf([ROW(reply, MAC), ROW(target, MINI)])), () => inboxApi.list());
    const draft = `/api/inbox/m/${MAC}/threads/${reply}/draft`;
    const asked = await withFetch(
      (url) => url === draft ? json({ draft: { thread_id: reply, body: 'Notes', mentions: [mention] } }) : json({ thread: { thread_id: target, messages: [] }, cursor: 1 }),
      async () => {
        await inboxApi.saveReplyDraft(reply, 'Notes', null, null, undefined, undefined, null, [mention]);
        await inboxApi.replyDraft(reply);
        await inboxApi.thread(target);
      },
    );
    expect(isContested(target)).toBe(false);
    expect(asked).toEqual([draft, draft, `/api/inbox/m/${MINI}/threads/${target}`]);
  });

  test('a coordinator and a Combine can refer to another machine’s threads without claiming them', () => {
    const worker = 'msg_01K00000000000000000000003';
    const chat = 'msg_01K00000000000000000000004';
    const combined = 'msg_01K00000000000000000000005';
    rememberMachine([worker], MINI);
    const question = { message_id: chat, stand_in: { thread_id: worker, machine: MINI, question: `${worker}/choice` } };
    const coordinator = { id: 'coo_01K00000000000000000000001', thread_id: chat, managed: [{ thread_id: worker, machine: MINI }], activity: [{ thread_id: worker }] };
    const combine = { id: 'cmb_01K00000000000000000000001', threads: [{ id: worker }], thread: { id: combined } };
    for (const answer of [{ question }, { coordinator }, { combines: [combine] }]) rememberMachine(idsIn(answer), MAC);
    expect(machineOf(worker)).toBe(MINI);
    expect(machineOf(chat)).toBe(MAC);
    expect(machineOf(combined)).toBe(MAC);
  });

  test('the server says an id is this machine\'s (id_is_local): the window stops forwarding it and asks this Inbox', async () => {
    const UNSEEN = 'msg_01KUNSEENLOCAL000000000001';
    rememberMachine([UNSEEN], MAC);
    const asked = await withFetch(
      (url) => (url.includes('/m/') ? json({ error: 'That is on this computer.', code: 'id_is_local', id: UNSEEN }, 409) : json({ ok: true })),
      () => inboxApi.sendNow(UNSEEN),
    );
    expect(asked).toEqual([`/api/inbox/m/${MAC}/messages/${UNSEEN}/send-now`, `/api/inbox/messages/${UNSEEN}/send-now`]);
    expect(machineOf(UNSEEN)).toBeNull();
  });

  for (const [first, second] of [
    [MAC, MINI],
    [MINI, MAC],
  ] as const) {
    test(`two peers claiming one id (${first === MAC ? 'MacBook' : 'Mini'} first): it routes to neither, and opening it is refused plainly`, async () => {
      await withFetch(() => json(listOf([ROW(REMOTE, first), ROW(REMOTE, second)])), () => inboxApi.list());
      expect(machineOf(REMOTE)).toBeNull();
      expect(isContested(REMOTE)).toBe(true);
      // A later list in the other order, or a frame from either, gives it to no one.
      await withFetch(() => json(listOf([ROW(REMOTE, second), ROW(REMOTE, first)])), () => inboxApi.list());
      rememberMachine([REMOTE], first);
      expect(machineOf(REMOTE)).toBeNull();
      let refused: unknown = null;
      const asked = await withFetch(
        () => json({}),
        () => inboxApi.thread(REMOTE).catch((cause) => (refused = cause)),
      );
      expect(asked).toEqual([]);
      expect(refused).toBeInstanceOf(InboxApiError);
      expect((refused as InboxApiError).code).toBe('machine_conflict');
    });
  }

  test("pinned artifacts: the reads ask every machine; a far pin's and a far Wall tile's thread, message and file go to its machine; a pin goes to the thread's machine", async () => {
    const FAR_THREAD = 'msg_01KREMOTE00000000000000T';
    const FAR_FILE = 'att_01KREMOTE00000000000000F';
    const FAR_PIN_FILE = 'att_01KREMOTE00000000000000P';
    const LOCAL_FILE = 'att_01KLOCAL000000000000000F';
    const row = (thread: string, file: string, machine?: string) => ({ key: file, thread_id: thread, message_id: thread, project: { id: REMOTE_PROJECT }, attachment: { id: file }, ...(machine ? { machine } : {}) });
    const asked = await withFetch(
      (url) => json(url.includes('/artifact-pins') ? { pins: [{ key: FAR_PIN_FILE, thread_id: FAR_THREAD, pinned_at: '2026-11-20T10:00:00.000Z', machine: MAC }] } : { artifacts: [row(FAR_THREAD, FAR_FILE, MAC), row(LOCAL, LOCAL_FILE)], next_cursor: null, total: 2 }),
      async () => {
        await inboxApi.artifactPins();
        await inboxApi.artifacts({ pinned: true });
      },
    );
    expect(asked.map((url) => new URL(url, 'http://x').searchParams.get('machines'))).toEqual(['1', '1']);
    for (const id of [FAR_THREAD, FAR_FILE, FAR_PIN_FILE]) expect(machineOf(id)).toBe(MAC);
    expect(machineOf(LOCAL_FILE)).toBeNull();
    expect(machineOf(LOCAL)).toBeNull();
    const posts = await withFetch(
      () => json({ pins: [] }),
      async () => {
        await inboxApi.setArtifactPinned(FAR_THREAD, FAR_FILE, true);
        await inboxApi.setArtifactPinned(LOCAL, LOCAL_FILE, true);
      },
    );
    expect(posts).toEqual([`/api/inbox/m/${MAC}/artifact-pins`, '/api/inbox/artifact-pins']);
  });

  test('a forwarded answer teaches only its routed id fields, never any string under a key ending in _id', () => {
    const ids = idsIn({
      thread: { id: REMOTE, messages: [{ message_id: 'msg_01KREMOTE00000000000000001' }] },
      x_id: LOCAL,
      session_id: 'ses_01KREMOTE0000000000000001',
    });
    expect([...ids].sort()).toEqual(['msg_01KREMOTE00000000000000001', REMOTE]);
  });
});

describe('Update on a linked machine', () => {
  const behind = (extra: Partial<NonNullable<MachineView['update']>> = {}) => ({ phase: 'behind' as const, target: '0.28.49', from: '0.28.46', can_update: true, self_update: true, ...extra });
  const on = (update: MachineView['update'], extra: Partial<MachineView> = {}) => machine(MAC, 'MacBook', 'online', { update, ...extra });

  test('the word shows whenever a machine is behind, whatever the way to update it, and the press knows the way', () => {
    expect(machineNotice(on(behind()))?.kind).toBe('update');
    expect(machineNotice(on(behind({ can_update: false })))?.kind).toBe('too_old');
    expect(machineNotice(on(behind({ self_update: false })))?.kind).toBe('by_hand');
    // Asleep too: the word stays, and the dialog says why it can't run now.
    expect(machineNotice(on(behind(), { state: 'offline' }))?.kind).toBe('update');
    for (const update of [behind(), behind({ can_update: false }), behind({ self_update: false })]) expect(machineNotice(on(update))?.word).toBe('Update');
  });

  test('a machine with nothing to say, and this machine, draw nothing', () => {
    expect(machineNotice(on(null))).toBeNull();
    expect(machineNotice(machine(MAC, 'MacBook', 'online'))).toBeNull();
    expect(machineNotice(machine(SELF, 'Studio', 'online', { update: behind() }))).toBeNull();
  });

  test('only what is moving spins: a state that needs the person never looks like progress', () => {
    const phases = ['updating', 'ready', 'failed', 'restarting', 'not_back', 'updated'] as const;
    const busy = phases.filter((phase) => machineNotice(on(behind({ phase })))?.busy);
    expect(busy).toEqual(['updating', 'restarting']);
    for (const phase of phases) expect(machineNotice(on(behind({ phase })))?.kind).toBe(phase);
  });

  test('a target it has not named yet still reads as a sentence, never "null"', () => {
    for (const phase of ['behind', 'updating', 'ready', 'failed', 'restarting', 'updated'] as const) {
      const notice = machineNotice(on(behind({ phase, target: null })))!;
      expect(`${notice.line} ${notice.tip}`).not.toContain('null');
    }
  });

  test('restarting is not asleep: a machine this Inbox just updated never reads as gone for the night', () => {
    const restarting = machine(MAC, 'MacBook', 'offline', { update: behind({ phase: 'restarting' }) });
    expect(awayLine(restarting)).not.toContain('asleep');
    expect(awayLine(machine(MAC, 'MacBook', 'offline'))).toContain('asleep');
    // Not back: "asleep" would say to wait.
    const notBack = machine(MAC, 'MacBook', 'offline', { update: { phase: 'not_back', target: '0.28.49', from: '0.28.46', can_update: true, self_update: true } });
    expect(awayLine(notBack)).toBe('MacBook has not come back after restarting');
    expect(threadAwayLine(notBack)).toBe('MacBook has not come back after restarting. This thread opens when it is back.');
  });

  test("Snooze says why on a machine whose list keeps none; a machine not read yet, or one that keeps them, isn't named", () => {
    const old = machine(MAC, 'MacBook', 'online', { snooze_old: true, snoozes: false });
    const unread = machine(MINI, 'Mini', 'online', { snoozes: false });
    const model = machinesModel([machine(SELF, 'Studio', 'online'), old, unread]);
    expect(snoozeBlockedBy(row('mac', 'waiting', MAC), model)?.id).toBe(MAC);
    expect(snoozeBlockedBy(row('mini', 'waiting', MINI), model)).toBeNull();
    expect(snoozeBlockedBy(row('own', 'waiting'), model)).toBeNull();
    const keeps = machinesModel([machine(SELF, 'Studio', 'online'), machine(MAC, 'MacBook', 'online', { snooze_old: true, snoozes: true })]);
    expect(snoozeBlockedBy(row('mac', 'waiting', MAC), keeps)).toBeNull();
  });
});

describe('the held writes this window keeps', () => {
  const at = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString();
  const byKey = (...entries: OutboxView[]) => new Map(entries.map((entry) => [entry.key, entry] as const));
  const keys = (entries: ReadonlyMap<string, OutboxView>) => [...entries.keys()].sort();

  test('a delivered one no read lists stays; a waiting one the read no longer has goes', () => {
    const shown = byKey(outbox('gone', 'messages/msg_1/reply', 'delivered'), outbox('settled', 'messages/msg_1/reply', 'queued'));
    expect(keys(outboxAfterRead(shown, shown, []))).toEqual(['gone']);
  });

  test('of many delivered ones the last to land stay, however long ago they were held; every other stays', () => {
    const old = Array.from({ length: 400 }, (_, n) => outbox(`d${n}`, 'messages/msg_1/reply', 'delivered', { settled_at: at(n) }));
    const entries = byKey(outbox('late', 'messages/msg_1/reply', 'delivered', { settled_at: at(9_000) }), outbox('waits', 'messages/msg_1/reply', 'queued'), outbox('lost', 'messages/msg_1/reply', 'dropped', { settled_at: at(0) }), ...old);
    trimDelivered(entries);
    expect([...entries.values()].filter((entry) => entry.state === 'delivered').length).toBe(300);
    expect(['late', 'waits', 'lost', 'd399', 'd0'].map((key) => entries.has(key))).toEqual([true, true, true, true, false]);
  });
});
