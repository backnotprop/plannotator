/**
 * The coordinator's page, "Where it starts agents" (Cloud agents plan, step 3, at the owner's word, 2026-12-15: "be
 * aware of my compute and budget, and spread accordingly. Learn and document my preferences"). No fixed rules: the
 * coordinator decides from this computer's load, each linked account's room and the plan's usage (`coordinator usage`),
 * and follows the person's rules, which it saves itself in the one rules list. This section says so and shows which of
 * boat and Conductor are linked on the coordinator's own computer (`GET /api/inbox/cloud-accounts/linked`, a linked
 * one's through its door, mark `cloud-linked`). Shown once either is linked there.
 */
import { useEffect, useState } from 'react';
import type { InboxCloudLinked } from '@plannotator/core/inbox-cloud-accounts';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { get } from '../api';
import { CloudAccountMark } from '../cloud/accountMarks';
import { useCloudAgentsOn } from '../cloud/cloudAgentsOn';
import { hasMachineMark, inboxUrl } from '../inboxUrl';

const PLACE = { boat: 'boat', conductor: 'Conductor' } as const;

export function CoordinatorWhere({ coordinator }: { coordinator: InboxCoordinator }) {
  const machine = coordinator.machine ?? null;
  const on = useCloudAgentsOn();
  const reachable = on && (!machine || hasMachineMark(machine, 'cloud-linked'));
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
  if (!on || !view?.linked?.length) return null;
  return (
    <section className="ib-co-sec" aria-labelledby="ib-co-where-h" data-co-where="">
      <h3 id="ib-co-where-h">Where it starts agents</h3>
      <p className="ib-co-hint">It decides from this computer's load, your accounts' room and your plan's usage, and follows your rules. Cloud starts are not on yet, so for now every agent starts here.</p>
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
