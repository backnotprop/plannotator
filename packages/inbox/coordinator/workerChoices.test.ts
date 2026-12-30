import { expect, test } from 'bun:test';
import type { Computers } from './coordinatorComputers';
import { pickedWorkers, workerChoices } from './workerChoices';

const mac = { machine: 'mac', name: 'MacBook', home: null, projects: [] };
const studio = { machine: 'studio', name: 'Studio', home: null, projects: [] };
const codex = { agent: 'codex', name: 'Codex' };

test('the first exception to all ready keeps the same agent on a second computer and skips unavailable workers', () => {
  const computers: Computers = [
    { ...mac, workers: [codex, { agent: 'pi', name: 'Pi', code: 'too_old' }] },
    { ...studio, workers: [codex, { agent: 'muse', name: 'Muse', notStartable: true }] },
  ];
  const ready = workerChoices(computers, false).filter((worker) => !worker.problem);
  const defaults = pickedWorkers(ready);
  expect(defaults.count).toBe(2);
  const picks = defaults.toggle(ready.find((worker) => worker.machine === 'mac')!);
  expect(picks).toEqual([{ machine: 'studio', agent: 'codex' }]);
  expect(pickedWorkers(ready, picks).all).toBe(false);
  expect(pickedWorkers(ready, []).count).toBe(0);
});

test('changing a local choice while Studio is away retains its selection when it returns under a new name', () => {
  const workers = [{ machine: studio.machine, agent: codex.agent }];
  const ready = workerChoices([{ ...mac, workers: [codex] }, { ...studio, away: true }], false);
  const picks = pickedWorkers(ready, workers).toggle(ready[0]!);
  const awake = workerChoices([{ ...mac, workers: [codex] }, { ...studio, name: 'Office', workers: [codex] }], false);
  expect(pickedWorkers(awake, picks).count).toBe(2);
});

test('the fix follows the affected computer, and a boat-only agent never appears when cloud is off', () => {
  const computers: Computers = [
    { ...mac, workers: [{ ...codex, boatOnly: true }] },
    { ...studio, workers: [{ ...codex, code: 'signed_out' }] },
  ];
  const local = workerChoices(computers, false);
  expect(local).toHaveLength(1);
  expect(local[0]?.problem?.fix).toContain('Studio');
  expect(local[0]?.problem?.fix).toContain('codex login');
  expect(workerChoices(computers, true).filter((worker) => !worker.problem)).toHaveLength(1);
});
