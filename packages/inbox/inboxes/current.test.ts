/** Which requests name the Inbox shown. A thread made on a linked computer without one lands in the first, and Archive all without one reaches every Inbox. */
import { afterEach, expect, test } from 'bun:test';
import { INBOX_FIRST_ID, type InboxDef } from '../../shared/inbox/inbox-set';
import { inboxUrl, resetMachineRoutes, setLinkedMachines } from '../inboxUrl';
import { readHere, showInbox, takeInboxes, writeHere } from './current';

const first: InboxDef = { id: INBOX_FIRST_ID, name: 'Inbox', colour: 'violet', created_at: '' };
const home: InboxDef = { id: `box_${'0'.repeat(25)}1`, name: 'Home', colour: 'green', created_at: '' };
const far = `ibx_${'0'.repeat(26)}`;
afterEach(() => (takeInboxes(undefined), resetMachineRoutes()));

test('with one Inbox no request changes', () => {
  const body = {};
  for (const list of [undefined, [first]]) {
    takeInboxes(list);
    expect(readHere(inboxUrl('/cards', 'machines=1'))).toBe(inboxUrl('/cards', 'machines=1'));
    expect(writeHere(inboxUrl('/projects/prj_1/resolve'), body)).toBe(body);
  }
});

test('with several, a page and a bulk change name the one shown; a thread does not', () => {
  takeInboxes([first, home]);
  showInbox(home.id);
  expect(readHere(inboxUrl('/cards', 'machines=1'))).toBe(inboxUrl('/cards', `machines=1&inbox=${home.id}`));
  expect(readHere(inboxUrl('/decisions', 'thread=msg_1'))).toBe(inboxUrl('/decisions', 'thread=msg_1'));
  expect(writeHere(inboxUrl('/projects/prj_1/resolve'), {})).toEqual({ inbox: home.id });
  expect(writeHere(inboxUrl('/later'), { kind: 'new', request: { body: 'Hi' } })).toEqual({ kind: 'new', request: { inbox: home.id, body: 'Hi' } });
  expect(writeHere(inboxUrl('/threads/msg_1/read'), {})).toEqual({});
});

test('a linked computer is told the Inbox too; one that keeps a single Inbox makes in the first, and a bulk change still names the one shown', () => {
  takeInboxes([first, home]);
  showInbox(home.id);
  const linked = (marks: string[]) => setLinkedMachines([{ id: far, name: 'Studio', marks, list_cursor: 1 }]);
  const made = (route: string) => writeHere(inboxUrl(route, undefined, far), {}).inbox;
  linked(['inboxes']);
  for (const route of ['/messages', '/cards', '/scheduled', '/super', '/projects/prj_1/tags', '/projects/prj_1/resolve']) expect(made(route)).toBe(home.id);
  expect(readHere(inboxUrl('/tidy', undefined, far))).toBe(inboxUrl('/tidy', `inbox=${home.id}`, far));
  linked([]);
  expect(made('/messages')).toBe(INBOX_FIRST_ID);
  expect(made('/projects/prj_1/resolve')).toBe(home.id);
});
