/** A passed-up question's "Based on" file opens full in the coordinator chat, as in its own thread (PR 5769). */
import { expect, test } from 'bun:test';
import { passedUpActs, type PassedUpWiring } from './passedUpBody';

test('a Based on file opens full from a passed-up card; any other link keeps the person’s view', () => {
  const opened: [string, string | null][] = [];
  const nothing = () => {};
  const wire = { change: nothing, tryPrototype: nothing, openThread: nothing, comments: { onSave: nothing, onDelete: nothing }, openFile: (file: { id: string }, view?: string | null) => opened.push([file.id, view ?? null]) } as unknown as PassedUpWiring;
  const acts = passedUpActs(wire);
  acts.openFromMessage({ id: 'att_notes', kind: 'markdown', name: 'notes.md' }, 'full');
  acts.openFromMessage({ id: 'att_page', kind: 'html', name: 'landing.html' }, null);
  expect(opened).toEqual([['att_notes', 'full'], ['att_page', null]]);
});
