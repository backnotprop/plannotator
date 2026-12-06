import { describe, expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { addressedHostName } from './lineNames';

const OMP_SESSION = '019a7d1e-4c2b-7f00-9a3e-5b6c7d8e9f01';
const PI_SESSION = '3f1b2c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

/** A person's root New message started: its launch record, as the thread's read carries it. */
const launched = (agent: 'pi' | 'oh-my-pi', session: string): InboxMessageWire =>
  ({ id: `msg_${agent}`, author: { kind: 'person' }, to: { host: 'pi', session }, launch: { id: `lch_${agent}`, agent, session_ref: session } }) as unknown as InboxMessageWire;

describe('addressedHostName (#3443)', () => {
  test('an Oh My Pi session New message started is named Oh My Pi, though it is host pi on the wire', () => {
    expect(addressedHostName('pi', OMP_SESSION, [launched('oh-my-pi', OMP_SESSION)])).toBe('Oh My Pi');
  });

  test('a Pi session stays Pi: one Pi launched, one never launched here, or an Oh My Pi launch of another session', () => {
    expect(addressedHostName('pi', PI_SESSION, [launched('pi', PI_SESSION)])).toBe('Pi');
    expect(addressedHostName('pi', PI_SESSION, [])).toBe('Pi');
    expect(addressedHostName('pi', PI_SESSION, [launched('oh-my-pi', OMP_SESSION)])).toBe('Pi');
    expect(addressedHostName('pi', null, [launched('oh-my-pi', OMP_SESSION)])).toBe('Pi');
  });

  test('another host is its own name', () => {
    expect(addressedHostName('codex', OMP_SESSION, [launched('oh-my-pi', OMP_SESSION)])).toBe('Codex');
  });
});
