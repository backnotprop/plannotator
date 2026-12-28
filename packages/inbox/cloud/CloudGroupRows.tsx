import type { ReactNode } from 'react';
import { MachineFold } from '../agents/MachineFold';
import type { AgentEntry } from '../agents/model';
import type { MachinesModel } from '../machines';
import { useCloudEnvironmentFolds } from './cloudEnvironmentFolds';
import { cloudEnvironmentGroups, cloudEnvironmentMachine } from './cloudSessionGroups';

/** The sidebar's cloud agents: each environment folds its sessions, which sit under their repository's heading; then the rest. */
export function CloudGroupRows({ entries, machines, idPrefix, drawRow }: { entries: readonly AgentEntry[]; machines: MachinesModel; idPrefix: string; drawRow: (entry: AgentEntry) => ReactNode[] }) {
  const { environments, others } = cloudEnvironmentGroups(entries);
  const machineName = (id: string) => machines.all.find((view) => view.id === id)?.name ?? null;
  const folds = useCloudEnvironmentFolds();
  return (
    <>
      {environments.map((env) => {
        const open = !folds.closed(env.id);
        const machine = cloudEnvironmentMachine(env, environments, machines.self, machineName);
        const rowsId = `${idPrefix}-${env.id}`;
        return (
          <div key={`${env.machine ?? ''}/${env.id}`} className="ib-cloudenv" data-cloud-env={env.id}>
            <div className="ib-mside ib-agents-cap ib-cloudenv-cap" data-folds="">
              <div className="ib-proj ib-proj-quiet">
                <span className="ib-name" dir="auto">
                  {env.name}
                  {machine && <span className="ib-cloudenv-m"> · {machine}</span>}
                </span>
              </div>
              <MachineFold foldKey={env.id} label={machine ? `${env.name}, on ${machine}` : env.name} open={open} count={env.count} controls={rowsId} onToggle={() => folds.toggle(env.id)} />
            </div>
            <div id={rowsId}>
              {open &&
                env.repos.map((group) => (
                  <div key={group.repo ?? ''} className="ib-cloudrepo" role="group" aria-label={group.repo ?? undefined}>
                    {group.repo && (
                      <div className="ib-cloudrepo-cap" dir="auto" title={group.repo}>
                        {group.repo}
                      </div>
                    )}
                    {group.entries.flatMap(({ entry, name }) => drawRow(name === entry.name ? entry : { ...entry, name }))}
                  </div>
                ))}
            </div>
          </div>
        );
      })}
      {others.flatMap(drawRow)}
    </>
  );
}
