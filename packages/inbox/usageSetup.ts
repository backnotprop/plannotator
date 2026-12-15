import type { InboxAgentsGroup, InboxListRow } from '@plannotator/core/inbox-types';
import type { OverviewGroup, OverviewTool } from './accountsOverview';
import type { AccountsView, MachineAccounts } from './useAccounts';
import type { UsageReads } from './usageReads';

export interface UsageStep {
  tool: OverviewTool;
  computer: string | null;
  key: string;
  text: string;
  wrote: boolean;
  command?: string;
  action?: 'enable' | 'agents';
}

type Activity = ReadonlyMap<string, ReadonlySet<string>>;
type Thread = Pick<InboxListRow, 'machine' | 'author' | 'addressee'>;

/** The list already identifies writers, including an agent that wrote once and disconnected.
 * A hand-off can belong to a different machine than the thread. Never infer a login from it. */
export function usageActivity(threads: readonly Thread[], groups: readonly InboxAgentsGroup[] | null, self: string | null): Activity {
  const used = new Map<string, Set<string>>();
  const add = (id: string | undefined, host: string | null) => {
    if (!host) return;
    const machine = !id || id === self ? 'self' : id;
    if (!used.has(machine)) used.set(machine, new Set());
    used.get(machine)!.add(host);
  };
  for (const { author, machine, addressee } of threads) {
    if (author?.kind === 'agent') {
      add(author.machine ?? machine, author.host);
      if (author.host) add(author.machine ?? machine, 'writer:' + author.host);
    }
    if (addressee) add(addressee.machine ?? machine, addressee.host);
  }
  for (const group of groups ?? []) {
    for (const agent of group.agents) {
      if (agent.state === 'ended' || agent.moved || agent.runtime === 'oh-my-pi') continue;
      add(group.machine, agent.host);
      if (agent.host === 'pi' && agent.live) add(group.machine, agent.runs_on ? 'pi-plan' : 'pi-session');
    }
  }
  return used;
}

export interface UsageSetupInput {
  activity: Activity;
  view: AccountsView | null;
  machines: MachineAccounts[];
  usage: UsageReads;
  canEnable: boolean;
}

/** Each instruction needs both evidence of use and a specific response from that computer.
 * A missing answer (including an offline peer) is never an invitation to sign in. */
export function usageSteps({ activity, view, machines, usage, canEnable }: UsageSetupInput): UsageStep[] {
  const steps: UsageStep[] = [];
  let offered = false;
  for (const { id, name, read } of [{ id: 'self', name: null, read: view }, ...machines]) {
    const active = activity.get(id);
    if (!active || read?.state === 'offline' || read?.state === 'unreachable') continue;
    const source = id === 'self' ? usage : usage.linked.find((peer) => peer.id === id);
    const push = (tool: OverviewTool, text: string, extra: Pick<UsageStep, 'command' | 'action'> = {}, suffix = '') =>
      steps.push({ tool, text, wrote: active.has('writer:' + tool), key: tool + ':' + id + suffix, computer: name, ...extra });
    const unknown = (tool: OverviewTool, suffix = '') => {
      if (name) push(tool, 'Couldn’t read usage. Check Settings → Agents on ' + name + '.', {}, suffix);
      else push(tool, 'Couldn’t read usage. Check Settings → Agents.', { action: 'agents' }, suffix);
    };
    if (active.has('claude-code')) {
      // One press sets the shared preference. Never offer it for an environment override.
      if (read?.state === 'off' && canEnable && !offered) {
        push('claude-code', 'Show your Claude plan and its limits here.', { action: 'enable' });
        offered = true;
      } else if (view && view.state !== 'off' && read?.state === 'not_installed') {
        push('claude-code', 'The Inbox can’t find Claude Code. If it’s already on this computer, restart the Inbox.');
      } else if (view && view.state !== 'off' && read?.state === 'accounts') {
        const main = read.accounts.find((a) => a.active);
        if (main?.usageStatus === 'no_credentials' || main?.usageStatus === 'relogin_required') {
          push('claude-code', 'Sign in to Claude Code in Terminal.', { command: 'claude auth login' }, ':' + main.number);
        }
      }
    }
    if (active.has('codex')) {
      switch (source?.codex?.read.state) {
        case 'signed_out':
          push('codex', 'Run this in Terminal and sign in with ChatGPT.', { command: 'codex login' }, ':main');
          break;
        case 'missing':
          push('codex', 'The Inbox can’t find Codex. If it’s installed, restart the Inbox.');
          break;
        case 'unknown':
          unknown('codex', ':main');
          break;
      }
    }
    if (active.has('opencode')) {
      if (source?.opencode?.read.state === 'signed_out') {
        push('opencode', 'If you use Go or budgets, choose “OpenCode” and sign in.', { command: '/connect' });
      } else if (source?.opencode?.read.state === 'unknown') {
        unknown('opencode', ':main');
      }
    }
    if (active.has('antigravity')) {
      switch (source?.antigravity?.read.state) {
        case 'missing':
          push('antigravity', 'The Inbox can’t find the Antigravity CLI. If it’s installed, restart the Inbox.');
          break;
        case 'unknown':
          unknown('antigravity');
          break;
        case 'old':
          push('antigravity', 'In Terminal, update Antigravity to 1.5.22 or later.', { command: 'agy update' });
          break;
        case 'signed_out':
          push('antigravity', 'For plan limits, sign in with Google. API keys are billed per use.', { command: 'agy login' });
          break;
      }
    }
    if (active.has('pi-session') && !active.has('pi-plan')) {
      push('pi', 'Update the Plannotator extension in Pi to see which plan it uses.');
    }
  }
  return steps;
}

/** A step replaces only the specific problem it explains. Keep the other computer's reading,
 * added accounts, and anything with a real usage figure in place. */
export function withoutSetupRows(groups: OverviewGroup[], steps: UsageStep[]): OverviewGroup[] {
  if (!steps.length) return groups;
  const keys = new Set(steps.map((step) => step.key));
  return groups.flatMap((group) => {
    const rows = group.rows.filter((row) => !row.problem || row.removable || !keys.has(row.key));
    const line = group.tool === 'claude-code' && keys.has('claude-code:self') ? null : group.line;
    return rows.length || line ? [{ ...group, rows, line }] : [];
  });
}
