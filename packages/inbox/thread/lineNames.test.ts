import { describe, expect, test } from 'bun:test';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { addressedHostName } from './lineNames';
import { redirectedName } from '../components/ReplyRoute';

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

/** An agent's message in the thread: an Oh My Pi session's is stored as host pi, named "Oh My Pi" (inbox-runtime-name.ts). */
const wrote = (id: string, session: string, name: string | null): InboxMessageWire =>
  ({ id, author: { kind: 'agent', host: 'pi', session, name } }) as unknown as InboxMessageWire;

describe('an Oh My Pi session started by hand: named from its own message in the thread', () => {
  const omp = wrote('msg_omp', OMP_SESSION, 'Oh My Pi');
  const pi = wrote('msg_pi', PI_SESSION, null);

  test('the delivery line names it Oh My Pi; a Pi session that wrote stays Pi', () => {
    expect(addressedHostName('pi', OMP_SESSION, [pi, omp])).toBe('Oh My Pi');
    expect(addressedHostName('pi', PI_SESSION, [pi, omp])).toBe('Pi');
    expect(addressedHostName('pi', PI_SESSION, [wrote('msg_pi2', PI_SESSION, 'Pi')])).toBe('Pi');
  });

  test('a reply sent elsewhere names the session that took it the same way, and marks another session of the same agent', () => {
    // Asked by a Pi session, taken by the Oh My Pi one: two different agents, no "(another session)".
    expect(redirectedName({ host: 'pi', session: OMP_SESSION }, pi, [pi, omp])).toBe('Oh My Pi');
    // Asked by the Oh My Pi session, taken by a Pi one.
    expect(redirectedName({ host: 'pi', session: PI_SESSION }, omp, [pi, omp])).toBe('Pi');
    // Asked by another Oh My Pi session: the same agent, so it says which.
    const other = wrote('msg_omp2', '7c1d2e3f-0000-4000-8000-000000000001', 'Oh My Pi');
    expect(redirectedName({ host: 'pi', session: OMP_SESSION }, other, [other, omp])).toBe('Oh My Pi (another session)');
    expect(redirectedName({ host: 'pi', session: PI_SESSION }, wrote('msg_pi3', '7c1d2e3f-0000-4000-8000-000000000002', null), [pi])).toBe('Pi (another session)');
  });
});
