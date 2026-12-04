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
import { useEffect, useMemo, useState } from 'react';
import { inboxApi } from '../api';
import type { TagOption } from '../tags';

export type AgentKind = { agent: string; name: string };

/** The id of a kind's row: never a session id, so nothing could send it as one. */
export const KIND_TAG_PREFIX = 'kind:';

/** The options with the kinds of agent added (one row each, after the live sessions; none twice). */
export function withAgentKinds(options: readonly TagOption[], kinds: readonly AgentKind[]): TagOption[] {
  const rows: TagOption[] = kinds
    .filter((kind, i) => kinds.findIndex((k) => k.agent === kind.agent) === i)
    .map((kind) => ({ id: `${KIND_TAG_PREFIX}${kind.agent}`, host: kind.agent, label: kind.name, agent: kind.name, detail: `New ${kind.name} session`, group: kind.name, owner: false, wakes: false, taggable: true, project: null }));
  return [...options, ...rows];
}

/** The pane's `tagSeam` for a coordinator's chat (`on`), else null. Reads the kinds once per chat opened. */
export function useCoordinatorTags(on: boolean): ((options: TagOption[]) => TagOption[]) | null {
  const [kinds, setKinds] = useState<readonly AgentKind[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    inboxApi.composeSessions().then(
      (model) => live && setKinds((model.launch?.agents ?? []).map((a) => ({ agent: a.agent, name: a.name }))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [on]);
  return useMemo(() => (on ? (options: TagOption[]) => withAgentKinds(options, kinds) : null), [on, kinds]);
}
