import { afterEach, expect, test } from 'bun:test';
import { QueryObserver } from '@tanstack/react-query';
import type { MachineView } from '../api';
import { createInboxQueryClient } from './client';
import { hearMachines, resetMachineStates } from './machineStates';

afterEach(resetMachineStates);

test("a coordinator's artifacts that no computer could answer are asked for again once it is back, with no new message", async () => {
  const client = createInboxQueryClient();
  const laptop = (state: MachineView['state']) => [{ id: 'm_laptop', name: 'Laptop', state } as MachineView];
  let away = true;
  let asked = 0;
  const strip = new QueryObserver(client, {
    queryKey: ['coordinator-artifacts', 'coo_1', 'stamp'],
    queryFn: async () => { asked++; if (away) throw new Error('a computer is away'); return ['landing.png']; },
  });
  const stop = strip.subscribe(() => {});
  hearMachines(client, laptop('offline'));
  await Bun.sleep(20);
  expect(asked).toBe(1);
  away = false;
  hearMachines(client, laptop('online'));
  await Bun.sleep(20);
  expect(strip.getCurrentResult().data).toEqual(['landing.png']);
  hearMachines(client, laptop('offline'));
  hearMachines(client, laptop('online'));
  await Bun.sleep(20);
  expect(asked).toBe(2);
  stop();
  client.clear();
});
