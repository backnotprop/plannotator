/**
 * `@` in a coordinator's chat (docs/agent-guides/inbox-coordinator.md; owner, 2026-12-03: "It tells the coordinator
 * which agent to use"). The message goes to the coordinator only: a tag stays in the words as the agent's name, and
 * the Send carries no tags or recipients beyond the coordinator (the pane's `tagSeam`, components/Thread.tsx; the
 * server strips any that come). Besides the live sessions, `@` offers the kinds of agent the coordinator can start:
 * the ones New message's To offers as "New <agent> session" (`/api/inbox/sessions`' launch block), each in its
 * agent's group, so `@Codex` reads as the agent to use.
 *
 * In the window's main bundle, tiny; no read and no state for a pane that is not a coordinator's chat.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { coordinatorStartAgents } from '../../shared/inbox/coordinator-agents';
import { inboxApi } from '../api';
import { TAG_READERS_GROUP, type TagOption } from '../tags';

export type AgentKind = { agent: string; name: string };

/** The id of a kind's row: never a session id, so nothing could send it as one. */
export const KIND_TAG_PREFIX = 'kind:';

/**
 * The options with the kinds of agent added, none twice: each the last row of its agent's group, or, with no session of
 * that agent running, its own group after the live agents' (before the readers', which stay last).
 */
export function withAgentKinds(options: readonly TagOption[], kinds: readonly AgentKind[]): TagOption[] {
  const out = [...options];
  kinds
    .filter((kind, i) => kinds.findIndex((k) => k.agent === kind.agent) === i)
    .forEach((kind) => {
      const row: TagOption = { id: `${KIND_TAG_PREFIX}${kind.agent}`, host: kind.agent, label: kind.name, agent: kind.name, detail: `New ${kind.name} session`, group: kind.name, owner: false, wakes: false, taggable: true, project: null };
      const last = out.reduce((at, o, i) => (o.group === kind.name ? i : at), -1);
      const readers = out.findIndex((o) => o.group === TAG_READERS_GROUP);
      out.splice(last >= 0 ? last + 1 : readers >= 0 ? readers : out.length, 0, row);
    });
  return out;
}

/**
 * The list in a coordinator's chat: its own session left out (it cannot be named to itself), the kinds added: only
 * the ones its `start` accepts (coordinatorStartAgents, the list the server checks). `kinds` are what New message
 * offers now, so Antigravity, Muse Code, Grok Build, Kiro, Copilot CLI, Devin CLI and Droid (COORDINATOR_WHEN_OFFERED) are among them while New message offers them
 * (Antigravity unless its off switch is set).
 */
export const coordinatorTagList = (options: readonly TagOption[], kinds: readonly AgentKind[]): TagOption[] => {
  const startable = coordinatorStartAgents((agent) => kinds.some((k) => k.agent === agent));
  return withAgentKinds(
    options.filter((o) => !o.owner),
    kinds.filter((k) => startable.includes(k.agent)),
  );
};

/** The agents New message offered when a coordinator's chat last read them: the page's "Starts new threads with" reads it, no read of its own. */
let offeredNow: readonly string[] = [];
const offeredListeners = new Set<() => void>();
const subscribeOffered = (listener: () => void) => {
  offeredListeners.add(listener);
  return () => void offeredListeners.delete(listener);
};
export const useCoordinatorOffered = (): readonly string[] => useSyncExternalStore(subscribeOffered, () => offeredNow, () => offeredNow);

/** The pane's `tagSeam` for a coordinator's chat (`on`), else null. Reads the kinds once per chat opened. */
export function useCoordinatorTags(on: boolean): ((options: TagOption[]) => TagOption[]) | null {
  const [kinds, setKinds] = useState<readonly AgentKind[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    inboxApi.composeSessions().then(
      (model) => {
        if (!live) return;
        const read = (model.launch?.agents ?? []).map((a) => ({ agent: a.agent, name: a.name }));
        setKinds(read);
        offeredNow = read.map((k) => k.agent);
        for (const listener of offeredListeners) listener();
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [on]);
  return useMemo(() => (on ? (options: TagOption[]) => coordinatorTagList(options, kinds) : null), [on, kinds]);
}
