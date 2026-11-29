/**
 * Project labels across machines (projectLabels.ts `projectMachineLabels`): a project on another machine carries
 * that machine only when its name is also a project's name on a different machine on screen.
 *
 * What this catches: another machine's project reading bare beside this machine's same-named projects that a
 * folder already tells apart ("api · work", "api · srv": the person could not tell where the bare "api" is); a
 * name nobody else has carrying its machine; this machine's own projects gaining a machine.
 */
import { expect, test } from 'bun:test';
import { projectMachineLabels } from './projectLabels';

const names = (entries: [string, string][]) => new Map(entries);

test('a name only one machine has reads bare; a name on two machines keeps the other machine', () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'harbor'], ['own-2', 'billing-svc']]) },
    { names: names([['far-1', 'fern-api'], ['far-2', 'billing-svc']]), machine: 'Laptop' },
  ]);
  expect(Object.fromEntries(labels)).toEqual({ 'own-1': 'harbor', 'own-2': 'billing-svc', 'far-1': 'fern-api', 'far-2': 'billing-svc · Laptop' });
});

test("another machine's project says where it is beside this machine's same-named projects told apart by folder", () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'api · work'], ['own-2', 'api · srv']]) },
    { names: names([['far-1', 'api']]), machine: 'Laptop' },
  ]);
  expect(labels.get('far-1')).toBe('api · Laptop');
  expect(labels.get('own-1')).toBe('api · work');
  expect(labels.get('own-2')).toBe('api · srv');
});

test('two same-named projects on one other machine, and nobody else with the name, keep their folders and no machine', () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'harbor']]) },
    { names: names([['far-1', 'api · work'], ['far-2', 'api · srv']]), machine: 'Laptop' },
  ]);
  expect(labels.get('far-1')).toBe('api · work');
  expect(labels.get('far-2')).toBe('api · srv');
});

test('names compare with case aside, across three machines', () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'Fern-API']]) },
    { names: names([['a-1', 'fern-api']]), machine: 'Laptop' },
    { names: names([['b-1', 'quill-docs']]), machine: 'Studio' },
  ]);
  expect(Object.fromEntries(labels)).toEqual({ 'own-1': 'Fern-API', 'a-1': 'fern-api · Laptop', 'b-1': 'quill-docs' });
});
