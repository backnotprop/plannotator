import { useRef, useState, type ReactNode } from 'react';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import * as storage from '@plannotator/ui/utils/storage';
import { ClaudeCloudSetup } from './ClaudeCloudSetup';
import { claudeCloudOn, type ClaudeCloudOn, type ClaudeCloudPairing } from './claudeCloud';
import { cloudReposOn, useCloudRepos } from './cloudRepos';
import type { ComposeStart } from './model';
import type { ToMachine } from './toMachines';

/** The pairings whose setup sheet was left before Done, by id: made, but maybe never pasted on claude.ai. */
const UNFINISHED = 'plannotator-inbox-claude-cloud-unfinished';
const unfinished = () => (storage.getItem(UNFINISHED) ?? '').split(' ').filter(Boolean);
const setUnfinished = (session: string, on: boolean) => storage.setItem(UNFINISHED, [...unfinished().filter((s) => s !== session), ...(on ? [session] : [])].join(' '));

/**
 * Claude cloud in New thread's To (claudeCloud.ts): what each computer can start, and the setup sheet its row opens
 * where nothing is set up. `off`: this message can't start one (New review reads the changes on this computer, and a
 * coordinator runs on one).
 */
export function useClaudeCloud(input: { blockOf: (machine: string | null) => InboxComposeLaunch | undefined; phone: boolean; off: boolean; machines: readonly string[] }) {
  const [made, setMade] = useState<{ machine: string | null; pairing: ClaudeCloudPairing } | null>(null);
  const [setup, setSetup] = useState<{ start: ComposeStart; machine: string | null; machineName: string | null } | null>(null);
  const done = useRef(false);
  const repos = useCloudRepos(input.off ? [] : [null, ...input.machines].filter((m) => !!input.blockOf(m)?.start_in?.claude_cloud));
  const on = (machine: string | null, machineName: string | null = null): ClaudeCloudOn | null => {
    if (input.off) return null;
    const there = claudeCloudOn(input.blockOf(machine)?.start_in, { phone: input.phone, made: made && made.machine === machine ? made.pairing : null, machineName, unfinished: unfinished() });
    return there && { ...there, repos: cloudReposOn(repos.read(machine), input.blockOf(machine)?.projects ?? []) };
  };
  return {
    on,
    /** What `on` depends on besides the computers' launch blocks. */
    key: `${input.off}:${made?.pairing.session ?? ''}:${repos.version}`,
    /** To's computers, each with what it can start on claude.ai. */
    machines: (machines: readonly ToMachine[]): ToMachine[] => machines.map((m) => ({ ...m, cloud: m.launch ? on(m.machine, m.self ? null : m.name) : null })),
    /** A pick of the row where nothing is set up opens the sheet; the pick stands once that is done. */
    setUp: (start: ComposeStart, machine: string | null, machineName: string | null): boolean => {
      if (!start.cloud || on(machine)?.pairings.length) return false;
      done.current = false;
      setSetup({ start, machine, machineName });
      return true;
    },
    sheet: (pick: (start: ComposeStart) => void): ReactNode =>
      setup && (
        <ClaudeCloudSetup
          machine={setup.machine}
          machineName={setup.machineName}
          focusAfter={() => document.querySelector<HTMLElement>(done.current ? 'dialog[data-compose] [data-compose-text] textarea' : 'dialog[data-compose] button[data-compose-to]')}
          onMade={(pairing) => setUnfinished(pairing.session, true)}
          onClose={() => setSetup(null)}
          onDone={(pairing) => {
            done.current = true;
            setUnfinished(pairing.session, false);
            setMade({ machine: setup.machine, pairing });
            setSetup(null);
            pick({ ...setup.start, cloud: { ...setup.start.cloud, pairing: pairing.session } });
          }}
        />
      ),
  };
}
