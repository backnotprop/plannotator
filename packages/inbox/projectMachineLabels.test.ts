/**
 * Project labels across machines (projectLabels.ts `projectMachineLabels`). Settings → Rows "Computer names on
 * projects" on (the default): a project on another machine always carries that machine. Off: only when its name
 * is also a project's name on a different machine on screen.
 *
 * What this catches: the default no longer naming every other machine (today's look changed for everyone who
 * never touched the switch); off, another machine's project reading bare beside this machine's same-named projects that a
 * folder already tells apart ("api · work", "api · srv": the person could not tell where the bare "api" is); a
 * name nobody else has carrying its machine; this machine's own projects gaining a machine.
 */
import { expect, test } from 'bun:test';
import { projectMachineLabels } from './projectLabels';

const names = (entries: [string, string][]) => new Map(entries);

test('on (the default): every project of another machine carries it, whatever its name; this machine\'s never', () => {
  const groups = [
    { names: names([['own-1', 'harbor'], ['own-2', 'billing-svc']]) },
    { names: names([['far-1', 'fern-api'], ['far-2', 'billing-svc'], ['far-3', 'quill-docs']]), machine: 'Laptop' },
  ];
  const want = { 'own-1': 'harbor', 'own-2': 'billing-svc', 'far-1': 'fern-api · Laptop', 'far-2': 'billing-svc · Laptop', 'far-3': 'quill-docs · Laptop' };
  expect(Object.fromEntries(projectMachineLabels(groups))).toEqual(want);
  expect(Object.fromEntries(projectMachineLabels(groups, false))).toEqual(want);
});

test('off: a name only one machine has reads bare; a name on two machines keeps the other machine', () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'harbor'], ['own-2', 'billing-svc']]) },
    { names: names([['far-1', 'fern-api'], ['far-2', 'billing-svc']]), machine: 'Laptop' },
  ], true);
  expect(Object.fromEntries(labels)).toEqual({ 'own-1': 'harbor', 'own-2': 'billing-svc', 'far-1': 'fern-api', 'far-2': 'billing-svc · Laptop' });
});

test("off: another machine's project says where it is beside this machine's same-named projects told apart by folder", () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'api · work'], ['own-2', 'api · srv']]) },
    { names: names([['far-1', 'api']]), machine: 'Laptop' },
  ], true);
  expect(labels.get('far-1')).toBe('api · Laptop');
  expect(labels.get('own-1')).toBe('api · work');
  expect(labels.get('own-2')).toBe('api · srv');
});

test('off: two same-named projects on one other machine, and nobody else with the name, keep their folders and no machine', () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'harbor']]) },
    { names: names([['far-1', 'api · work'], ['far-2', 'api · srv']]), machine: 'Laptop' },
  ], true);
  expect(labels.get('far-1')).toBe('api · work');
  expect(labels.get('far-2')).toBe('api · srv');
});

test('off: names compare with case aside, across three machines', () => {
  const labels = projectMachineLabels([
    { names: names([['own-1', 'Fern-API']]) },
    { names: names([['a-1', 'fern-api']]), machine: 'Laptop' },
    { names: names([['b-1', 'quill-docs']]), machine: 'Studio' },
  ], true);
  expect(Object.fromEntries(labels)).toEqual({ 'own-1': 'Fern-API', 'a-1': 'fern-api · Laptop', 'b-1': 'quill-docs' });
});
