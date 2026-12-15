/**
 * The coordinator's page, "Where it starts agents" (Cloud agents plan, step 3, at the owner's word, 2026-12-15: "be
 * aware of my compute and budget, and spread accordingly. Learn and document my preferences"). No fixed rules: the
 * coordinator decides from this computer's load, each linked account's room and the plan's usage (`coordinator usage`),
 * and follows the person's rules, which it saves itself in the one rules list. This section says so and shows which of
 * boat and Conductor are linked on the coordinator's own computer (`GET /api/inbox/cloud-accounts/linked`, a linked
 * one's through its door, mark `cloud-linked`), and the rules it saved (`rules.saved_by`, the one rules list across
 * machines) with Delete. Shown once either is linked there.
 */
import { useEffect, useState } from 'react';
import type { InboxCloudLinked } from '@plannotator/core/inbox-cloud-accounts';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { get, inboxApi } from '../api';
import { CloudAccountMark } from '../cloud/accountMarks';
import { hasMachineMark, inboxUrl } from '../inboxUrl';
import { shortTime } from '../format';

const PLACE = { boat: 'boat', conductor: 'Conductor' } as const;

/** Who saved a rule, on the rules' read (`rules.saved_by`, keyed by the rule's text; the follow-up to #5099). */
interface SavedBy {
  text: string;
  session: string;
  host: string | null;
  at: string;
  coordinator?: string;
}

/** The rules this coordinator saved and that are still in the person's list, newest first. */
function useLearned(coordinator: InboxCoordinator, on: boolean) {
  const [learned, setLearned] = useState<SavedBy[]>([]);
  const read = () =>
    inboxApi.settings().then(
      (model) => {
        const rules = model.prompts?.rules as { shared?: string | null; saved_by?: Record<string, SavedBy> } | undefined;
        const kept = new Set((rules?.shared ?? '').split('\n').map((line) => line.trim()));
        const mine = (e: SavedBy) => e.coordinator === coordinator.id || (!!coordinator.chat_agent && e.session === coordinator.chat_agent.session);
        setLearned(Object.values(rules?.saved_by ?? {}).filter((e) => mine(e) && kept.has(e.text.trim().split('\n')[0]!.trim())).sort((a, b) => b.at.localeCompare(a.at)));
      },
      () => setLearned([]),
    );
  useEffect(() => {
    if (on) void read();
  }, [on, coordinator.id, coordinator.chat_agent?.session]);
  // One rule out of every list that holds it (#5099's Settings remove); the list is read again after.
  const remove = (text: string) => inboxApi.savePrompts({ inbox: { remove_rule: text } } as Parameters<typeof inboxApi.savePrompts>[0]).then(read, () => {});
  return { learned, remove };
}

export function CoordinatorWhere({ coordinator }: { coordinator: InboxCoordinator }) {
  const machine = coordinator.machine ?? null;
  const reachable = !machine || hasMachineMark(machine, 'cloud-linked');
  const url = inboxUrl('/cloud-accounts/linked', undefined, machine);
  const [view, setView] = useState<InboxCloudLinked | null>(null);
  useEffect(() => {
    if (!reachable) return;
    let live = true;
    get<InboxCloudLinked>(url).then(
      (answer) => live && setView(answer),
      () => live && setView(null),
    );
    return () => {
      live = false;
    };
  }, [url, reachable]);
  const shown = !!view?.linked?.length;
  const { learned, remove } = useLearned(coordinator, shown);
  if (!shown) return null;
  return (
    <section className="ib-co-sec" aria-labelledby="ib-co-where-h" data-co-where="">
      <h3 id="ib-co-where-h">Where it starts agents</h3>
      <p className="ib-co-hint">It decides from this computer's load, your accounts' room and your plan's usage, and follows your rules. Cloud starts are not on yet, so for now every agent starts here.</p>
      <h4 className="ib-co-subh">What it has learned from you</h4>
      {learned.map((rule) => (
        <div className="ib-co-set ib-co-rule" key={rule.text} data-co-learned="">
          <span className="ib-co-rulet">{rule.text}</span>
          <span className="ib-co-hint">{shortTime(rule.at)}</span>
          <button type="button" className="ib-co-link" onClick={() => void remove(rule.text)} aria-label={`Delete the rule: ${rule.text}`}>
            Delete
          </button>
        </div>
      ))}
      <p className="ib-co-hint">Tell it in the chat how to spread work; it writes down what it learns here, in your rules.</p>
      {(['boat', 'conductor'] as const).map((provider) => {
        const linked = view.linked.find((l) => l.provider === provider);
        return (
          <div className="ib-co-set" key={provider} data-co-where-account={provider}>
            <span className="ib-co-setl">
              <span className="ib-co-cmark">
                <CloudAccountMark provider={provider} />
              </span>
              {PLACE[provider]}
            </span>
            {linked || machine ? (
              <span className="ib-co-hint">{linked ? `Linked${linked.account ? ` · ${linked.account}` : ''}` : 'Not linked'}</span>
            ) : (
              <a className="ib-co-link" href="#settings/cloud-agents">
                Link in Settings → Cloud agents
              </a>
            )}
          </div>
        );
      })}
    </section>
  );
}
