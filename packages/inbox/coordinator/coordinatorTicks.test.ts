/**
 * Ticking a coordinator's projects (coordinatorTicks.ts). What regresses if one fails: a coordinator left with nowhere
 * to sit, an added folder gone from the menu or sent as a project id, or a tick lost when one is added twice.
 */
import { expect, test } from 'bun:test';
import { folderProject, SCRATCH_PICK, type LaunchProject } from '../compose/model';
import { addTick, alsoOfTicks, tickRows, ticksLabel, toggleTick } from './coordinatorTicks';

const project = (name: string): LaunchProject => ({ id: `prj_${name}`, name, root: `/code/${name}`, exists: true });
const [harbor, ledger, website] = ['harbor', 'ledger', 'website'].map(project) as [LaunchProject, LaunchProject, LaunchProject];
const notes = folderProject('~/notes', 'notes');

test('unticking the project it sits in moves it to the next one ticked; the last one stays', () => {
  const two = toggleTick({ start: harbor, also: [] }, ledger);
  expect(two).toEqual({ start: harbor, also: [ledger] });
  const moved = toggleTick(two, harbor);
  expect(moved).toEqual({ start: ledger, also: [] });
  expect(toggleTick(moved, ledger)).toEqual(moved);
});

test('a folder added stays ticked when added again, is a row until it is a project, and goes as a folder', () => {
  const ticks = addTick(addTick({ start: harbor, also: [] }, notes), notes);
  expect(ticks.also).toEqual([notes]);
  expect(addTick(ticks, harbor)).toEqual(ticks);
  expect(tickRows([harbor, ledger], [harbor, ...ticks.also]).map((p) => p.name)).toEqual(['harbor', 'ledger', 'notes']);
  expect(alsoOfTicks([ledger, notes])).toEqual([{ project_id: 'prj_ledger' }, { folder: '~/notes' }]);
});

test('the button names two and counts the rest', () => {
  expect([[harbor], [harbor, ledger], [harbor, ledger, website]].map((ps) => ticksLabel(ps.map((p) => p.name)))).toEqual(['harbor', 'harbor, ledger', 'harbor, ledger +1']);
});

test("a scratch folder gives its place to the first project or folder picked, and keeps it once something is ticked beside it", () => {
  const scratch: LaunchProject = { id: SCRATCH_PICK, name: 'scratch', root: '/scratch', exists: true };
  expect(toggleTick({ start: scratch, also: [] }, harbor)).toEqual({ start: harbor, also: [] });
  expect(addTick({ start: scratch, also: [] }, notes)).toEqual({ start: notes, also: [] });
  expect(toggleTick({ start: scratch, also: [harbor] }, ledger)).toEqual({ start: scratch, also: [harbor, ledger] });
});
