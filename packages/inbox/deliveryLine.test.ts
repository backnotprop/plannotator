/**
 * The line under the person's last message (deliveryLine.ts). The failure
 * this catches: the owner's report, a reply to a working agent that read
 * "Saved for Claude Code. It sees it when it checks.", as if it were dropped
 * or the agent had to poll for it.
 */
import { describe, expect, test } from 'bun:test';
import { INBOX_ANTIGRAVITY_LINK_COMMAND, INBOX_SEND_NOW_SINCE } from '@plannotator/core/inbox-types';
import { deliveryLine, deliveryLinePlainText, deliveryText, restartNote, sentRowLine, type DeliveryLineInput } from './deliveryLine';
import { tagDeliveryLine } from './tags';
import { ackPillLine, shipItReactionSpeech } from './thread/ackLine';

const base: DeliveryLineInput = {
  name: 'Claude Code',
  deliveredAt: null,
  time: () => '5:12 PM',
  wakes: true,
  sendingNow: false,
  connection: undefined,
};

describe('the line under a sent reply', () => {
  test('a waking agent at work: queued until its turn ends, with Send now where its connection can take it', () => {
    expect(deliveryLine({ ...base, connection: { busy: true, idle_since: null, send_now: true } })).toEqual({
      state: 'queued',
      text: 'Queued · Claude Code is working; it gets this when its turn ends.',
      sendNow: true,
    });
    expect(deliveryLine({ ...base, connection: { busy: true, idle_since: null, send_now: false } }).sendNow).toBe(false);
  });

  test('waiting on T3 (a T3 that quit took its Claude, whose last poll still reads idle): queued, never Sending; delivered: unchanged', () => {
    const idle = { busy: false, idle_since: '2026-10-16T17:00:00.000Z', send_now: false };
    expect(deliveryLine({ ...base, name: 'T3 Code', connection: idle, waitsOnT3: true }).state).toBe('queued');
    expect(deliveryLine({ ...base, name: 'T3 Code', connection: idle, waitsOnT3: true, handed: true }).text).toBe('Handed to T3 Code; it takes this at its next step.');
    expect(deliveryLine({ ...base, name: 'T3 Code', connection: idle, waitsOnT3: true, deliveredAt: '2026-10-16T17:12:00.000Z' }).state).toBe('delivered');
  });

  test('idle: sending; after Send now: sending now; delivered: unchanged', () => {
    expect(deliveryLine({ ...base, connection: { busy: false, idle_since: '2026-10-16T17:00:00.000Z', send_now: true } })).toEqual({ state: 'sending', text: 'Sending to Claude Code…' });
    expect(deliveryLine({ ...base, sendingNow: true, connection: { busy: true, idle_since: null, send_now: true } })).toEqual({ state: 'sending', text: 'Sending to Claude Code now…' });
    expect(deliveryLine({ ...base, deliveredAt: '2026-10-16T17:12:00.000Z', connection: { busy: true, idle_since: null, send_now: true } })).toEqual({
      state: 'delivered',
      text: 'Delivered to Claude Code, 5:12 PM',
    });
  });

  test("pressed while the session cannot take it (its own Ask question holds it): queued, no second button", () => {
    expect(deliveryLine({ ...base, sendingNow: true, connection: { busy: true, idle_since: null, send_now: false } })).toEqual({
      state: 'queued',
      text: 'Queued · Claude Code is working; it gets this when its turn ends.',
      sendNow: false,
    });
  });

  test('not known yet, a connection that does not say, a session not connected now', () => {
    expect(deliveryLine(base).text).toBe('Queued for Claude Code; it gets this as its next turn.');
    expect(deliveryLine({ ...base, connection: { busy: null, idle_since: null, send_now: false } }).text).toBe('Queued for Claude Code; it gets this as its next turn.');
    expect(deliveryLine({ ...base, connection: null }).text).toBe('Queued for Claude Code; it gets this when its session is back.');
  });

  // Approval "inbox-stopped-reply": Claude Code refused the reply after the person stopped that session (#2780), and
  // takes nothing until they type there. "Sending" or "Queued" would promise a turn that is not coming.
  test('a session Claude Code holds until the person types: Stopped, whatever the turn state or Send now', () => {
    const stopped = { state: 'queued' as const, text: 'Stopped: goes in when you type in that session' };
    const idle = { busy: false, idle_since: '2026-10-16T17:00:00.000Z', send_now: true };
    expect(deliveryLine({ ...base, connection: { ...idle, held: true } })).toEqual(stopped);
    expect(deliveryLine({ ...base, sendingNow: true, connection: { ...idle, held: true } })).toEqual(stopped);
    expect(deliveryLine({ ...base, connection: { busy: null, idle_since: null, send_now: false, held: true } })).toEqual(stopped);
    // They typed and it went in: Delivered, not Stopped, even before the connection's next word clears the hold.
    expect(deliveryLine({ ...base, deliveredAt: '2026-10-16T17:12:00.000Z', connection: { ...idle, held: true } })).toEqual({
      state: 'delivered',
      text: 'Delivered to Claude Code, 5:12 PM',
    });
    // Not held: the ordinary words.
    expect(deliveryLine({ ...base, connection: { ...idle, held: false } }).text).toBe('Sending to Claude Code…');
    expect(deliveryLine({ ...base, connection: { busy: true, idle_since: null, send_now: false } }).text).toBe('Queued · Claude Code is working; it gets this when its turn ends.');
    expect(deliveryLine({ ...base, connection: null }).text).toBe('Queued for Claude Code; it gets this when its session is back.');
  });

  test('a cloud agent with no wake address (its connection polls): saved, then delivered, never queued for a turn', () => {
    const polls = { busy: null, idle_since: null, send_now: false, polls: true };
    expect(deliveryLine({ ...base, name: 'Muse by Meta', connection: polls })).toEqual({ state: 'saved', text: 'Saved for Muse by Meta. It sees it when it next reads this thread.' });
    expect(deliveryLine({ ...base, name: 'Muse by Meta', sendingNow: true, connection: polls }).state).toBe('saved');
    expect(deliveryLine({ ...base, name: 'Muse by Meta', deliveredAt: '2026-10-16T17:12:00.000Z', connection: polls }).text).toBe('Delivered to Muse by Meta, 5:12 PM');
  });

  test('an agent that only reads the thread keeps the truthful wording and never offers Send now', () => {
    const line = deliveryLine({ ...base, wakes: false, connection: { busy: true, idle_since: null, send_now: true } });
    expect(line).toEqual({ state: 'saved', text: 'Saved for Claude Code. It sees it when it next reads this thread.' });
  });

  test('the asking session ended, or a message addressed to a session that stopped: the existing lines', () => {
    expect(deliveryLine({ ...base, askerEnded: { name: 'Claude Code' } })).toMatchObject({ state: 'saved', ended: true });
    expect(deliveryLine({ ...base, undelivered: { host: 'Pi' } }).state).toBe('undelivered');
  });

  test('a message the Inbox assistant could not place waits for the person, never for a session to be resumed', () => {
    const line = deliveryLine({ ...base, name: 'Inbox assistant', undelivered: { host: 'Inbox assistant', assistant: true } });
    expect(line.state).toBe('undelivered');
    expect(line.text).not.toContain('resumed');
    expect(line.text).not.toContain('session stopped');
  });

  test("the Sent row: queued for a waking agent, saved for one that reads the thread (and from an older Inbox)", () => {
    expect(sentRowLine('Pi', true)).toBe('Queued for Pi; it gets this as its next turn.');
    expect(sentRowLine('Codex', false)).toBe('Saved for Codex. It sees it when it next reads this thread.');
    expect(sentRowLine('Codex', undefined)).toBe('Saved for Codex. It sees it when it next reads this thread.');
  });
});

// The restart line (owner approval "restart-warning"): it explains a missing Send now, so it shows only
// when the session works, has no Send now, and runs an older plugin; never for an engine too old for
// Send now (a restart would not bring it, and the owner chose to say nothing about that).
describe('restartNote', () => {
  const outdated = { loaded: '0.28.21', installed: '0.28.23', fix: 'restart' as const };
  const busy = { busy: true, idle_since: null, send_now: false, outdated, engine: '2.1.305', restart_command: 'cd ~/code/billing-api && claude --resume abc' };
  test('busy, no Send now, an older plugin: the fix is /reload-plugins, with the resume command for the fallback', () => {
    const note = restartNote(busy)!;
    expect(note.fix).toBe('restart');
    expect(note.command).toBe('cd ~/code/billing-api && claude --resume abc');
    expect(note.updateCommand).toBeNull();
  });
  test('the same version reinstalled, and an older mod whose version is unknown, still lead with /reload-plugins', () => {
    expect(restartNote({ ...busy, outdated: { loaded: '0.28.23', installed: '0.28.23', fix: 'restart' } })!.fix).toBe('restart');
    expect(restartNote({ ...busy, outdated: { loaded: null, installed: '0.28.23', fix: 'restart' } })!.fix).toBe('restart');
  });
  test('the installed plugin is behind this Inbox: update the plugin first', () => {
    const note = restartNote({ ...busy, outdated: { loaded: '0.28.23', installed: '0.28.23', fix: 'update_plugin', update_command: 'claude plugin update x' } });
    expect(note!.fix).toBe('update_plugin');
    expect(note!.updateCommand).toBe('claude plugin update x');
  });
  test('a session that loaded a plugin with Send now (0.28.24 on) lacks it for another reason: the line never blames the plugin', () => {
    expect(INBOX_SEND_NOW_SINCE).toBe('0.28.24');
    expect(restartNote({ ...busy, outdated: { loaded: '0.28.24', installed: '0.28.25', fix: 'restart' } })).toBeNull();
    expect(restartNote({ ...busy, outdated: { loaded: '0.29.0', installed: '0.29.1', fix: 'restart' } })).toBeNull();
    // A development build counts as having it; an unknown version (an older mod) and anything older do not.
    expect(restartNote({ ...busy, outdated: { loaded: '0.0.0-dev', installed: '0.28.25', fix: 'restart' } })).toBeNull();
    expect(restartNote({ ...busy, outdated: { loaded: null, installed: '0.28.25', fix: 'restart' } })).not.toBeNull();
    expect(restartNote({ ...busy, outdated: { loaded: '0.28.23', installed: '0.28.25', fix: 'restart' } })).not.toBeNull();
  });
  test('nothing while idle, with Send now, up to date, for an engine too old, for Pi, or from an older Inbox', () => {
    expect(restartNote({ ...busy, busy: false })).toBeNull();
    expect(restartNote({ ...busy, send_now: true })).toBeNull();
    expect(restartNote({ ...busy, outdated: null })).toBeNull();
    expect(restartNote({ ...busy, engine: '2.1.290' })).toBeNull();
    expect(restartNote({ ...busy, outdated: { loaded: '0.28.20', installed: '0.28.25', fix: 'update_extension' } })).toBeNull();
    expect(restartNote({ busy: true, idle_since: null, send_now: false })).toBeNull();
    expect(restartNote(null)).toBeNull();
  });
});

// The owner's report (2026-12-10): a reply under an idle session that did not take it read "Sending to Claude Code…"
// for 36 minutes. "Sending" has a clock: past a minute with no delivery, the Undelivered words say how long.
describe('a reply its session has not taken', () => {
  const NOW = Date.parse('2026-12-10T17:18:00.000Z');
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const idle = (since: string) => ({ busy: false, idle_since: ago(40 * 60_000), send_now: true, waits: { msg_r: { since, auto_since: null } } });
  const line = (over: Partial<DeliveryLineInput>) => deliveryLine({ ...base, now: NOW, waitingSince: over.connection?.waits?.msg_r?.since ?? null, ...over });

  test('an idle session 10 minutes on: Undelivered, how long, and that it has not taken it; no Send now', () => {
    const l = line({ connection: idle(ago(10 * 60_000)) });
    expect(l.text).toBe('Undelivered 10 min · Claude Code has not taken it yet');
    expect(l.state).toBe('queued');
    expect(l.sendNow).toBeUndefined();
  });

  test('within the first minute it is still Sending; with no clock at all (an older Inbox) too', () => {
    expect(line({ connection: idle(ago(30_000)) })).toMatchObject({ state: 'sending', text: 'Sending to Claude Code…' });
    expect(line({ connection: { busy: false, idle_since: ago(40 * 60_000), send_now: true } })).toEqual({ state: 'sending', text: 'Sending to Claude Code…' });
  });

  test('Send now pressed 10 minutes ago and still not taken: Undelivered, counted from when it began to wait', () => {
    const busy = { busy: true, idle_since: null, send_now: true, waits: { msg_r: { since: ago(15 * 60_000), auto_since: ago(15 * 60_000) } } };
    const l = line({ sendingNow: true, nowAt: ago(10 * 60_000), connection: busy });
    expect(l.text).toBe('Undelivered 15 min · Claude Code has not taken it yet');
    expect(l.sendNow).toBeUndefined();
    // Pressed a few seconds ago: Sending now, though it waited longer before the press.
    expect(line({ sendingNow: true, nowAt: ago(5_000), connection: busy }).text).toBe('Sending to Claude Code now…');
  });

  test('delivered after all: Delivered, whatever the clock says', () => {
    expect(line({ deliveredAt: ago(1_000), connection: idle(ago(36 * 60_000)) }).state).toBe('delivered');
  });
});

describe('a reply another agent read', () => {
  test('names the reader, with the time, in place of Delivered', () => {
    expect(deliveryLine({ ...base, deliveredAt: '2026-10-16T17:12:00.000Z', wakes: false, readBy: 'Claude Code' })).toMatchObject({
      state: 'delivered',
      text: 'Read by Claude Code, 5:12 PM',
    });
  });

  test('no record: today\'s wording, for a thread from before it was recorded', () => {
    expect(deliveryLine({ ...base, deliveredAt: '2026-10-16T17:12:00.000Z', wakes: false }).text).toBe('Delivered to Claude Code, 5:12 PM');
    expect(deliveryLine({ ...base, deliveredAt: '2026-10-16T17:12:00.000Z', wakes: false, readBy: null }).text).toBe('Delivered to Claude Code, 5:12 PM');
  });

  test('not delivered yet: the name changes nothing', () => {
    expect(deliveryLine({ ...base, wakes: false, name: 'Cursor', readBy: 'Claude Code' }).text).toStartWith('Saved for Cursor.');
  });
});

test('a Ship it reaction says Shipping only while the thread ships', () => {
  const ack = { at: '2026-12-13T10:40:00.000Z', settled_seq: null, reaction: { emoji: '🚢', label: 'Ship it' } } as unknown as Parameters<typeof ackPillLine>[0];
  const line = (a: typeof ack, shipping: boolean) => ackPillLine(a, 'Claude Code', true, () => '10:40 AM', undefined, Date.now(), shipping);
  expect(line(ack, true)).toEqual({ state: 'not-sent', text: 'Shipping' });
  expect(line({ ...ack, reaction: { emoji: '🎉' } }, true).text).toContain('goes to Claude Code');
  // No press happened (a linked older host sends its words): no "Shipping".
  expect(line(ack, false).text).toContain('goes to Claude Code');
  // Settled, then stopped or shipped: its words never went, and it no longer says Shipping.
  expect(line({ ...ack, settled_seq: 7, not_sent: 'shipping' }, false)).toEqual({ state: 'not-sent', text: 'Ship it sent' });
});

test('a Ship it reaction gets its own words and no Undo toast; any other reaction keeps the toast (null)', () => {
  expect(shipItReactionSpeech({ emoji: '🚢', label: 'Ship it' }, true)).toContain('Shipping');
  expect(shipItReactionSpeech({ emoji: '🚢' }, true)).not.toContain('10 seconds');
  expect(shipItReactionSpeech({ emoji: '🚢' }, false)).toContain('Stop');
  expect(shipItReactionSpeech({ emoji: '🎉', label: 'Party' }, true)).toBeNull();
  expect(shipItReactionSpeech(null, true)).toBeNull();
});

describe('an agy conversation not linked yet (`link`): every line carries its command', () => {
  const link = { busy: null, idle_since: null, send_now: false, link_command: INBOX_ANTIGRAVITY_LINK_COMMAND };
  const plain = `Saved for Antigravity. To wake it, ask the agent to run: ${INBOX_ANTIGRAVITY_LINK_COMMAND}`;

  // As the window has them: an unlinked agy session does not wake (`wakes` false); its connection carries the command.
  test('a 👍\'s one-line summary: saved, with the command inline', () => {
    const ack = { at: '2026-11-29T17:12:00.000Z', settled_seq: 4, note_id: 'msg_note' } as unknown as Parameters<typeof ackPillLine>[0];
    expect(ackPillLine(ack, 'Antigravity', false, () => '5:12 PM', link)).toEqual({ state: 'saved', text: `You, 5:12 PM · ${plain}` });
    // Linked: the ordinary line, no command.
    expect(ackPillLine(ack, 'Antigravity', true, () => '5:12 PM', { busy: false, idle_since: null, send_now: false }).text).not.toContain(INBOX_ANTIGRAVITY_LINK_COMMAND);
  });

  test('a tagged session\'s line carries the command to draw', () => {
    const line = tagDeliveryLine({ host: 'antigravity', session: 'ses_agy', wakes: false }, 'Antigravity', link, () => '5:12 PM', 'msg_reply');
    expect(line).toMatchObject({ state: 'saved', command: INBOX_ANTIGRAVITY_LINK_COMMAND });
    expect(deliveryLinePlainText(line)).toBe(plain);
    // Once it read the thread, it was seen: the read line, not the command.
    expect(tagDeliveryLine({ host: 'antigravity', session: 'ses_agy', wakes: false, read_at: '2026-11-29T17:13:00.000Z' }, 'Antigravity', link, () => '5:13 PM', 'msg_reply').command).toBeUndefined();
  });

  test('the plain form is the row tooltip\'s words, word for word', () => {
    const line = deliveryLine({ ...base, name: 'Antigravity', wakes: false, connection: link });
    expect(deliveryLinePlainText(line)).toBe(deliveryText('link', { name: 'Antigravity', at: null, time: () => '5:12 PM', undeliveredHost: 'Antigravity', endedName: 'Antigravity' }));
    expect(deliveryLinePlainText(line)).toBe(plain);
  });
});
