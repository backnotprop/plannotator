import { HostMark } from '../icons';
import { Tip } from '../components/Tip';
import { hostLabel, type ComposeTarget } from './model';
import { isCloudTarget } from './sessionNames';
import { SessionDetail } from './ToPicker';

/**
 * To's button's words for one running session (a computer), named first as the owner picked (sessionNames.tsx):
 * "[mark] <name> · Claude Code in harbor", the project cut as To's always is (`SessionDetail`); a cloud
 * agent "[mark] Grok Bot · cloud agent"; with no name, as before: "[mark] Claude Code · <project>". `name` is the
 * session's name (`useSessionNames`), the same one To's spoken name says (toName.ts `composeToName`). `apart`: what
 * tells a named session from another that reads the same (sessionApart.ts), in its Tip.
 */
export function ToSessionWords({ target, name, machine, apart }: { target: ComposeTarget; name: string | null; machine: string | null; apart?: string | null }) {
  const cloud = isCloudTarget(target);
  return (
    <>
      <HostMark host={target.host} agent={target.session} />
      {name ? (
        <Tip content={name} cut>
          <b data-compose-to-name="" dir="auto">
            {name}
          </b>
        </Tip>
      ) : (
        <b>{hostLabel(target.host, target.runtime)}</b>
      )}
      {/* Another machine's agent names its machine, as a start there does ("· kiln-render · Atlas"). */}
      {name && cloud ? (
        <span className="ib-cp-tod">· cloud agent</span>
      ) : (
        <SessionDetail name={target.project.name} root={target.project.root} label={name ? undefined : target.label} suffix={machine ?? undefined} apart={name ? apart : null} host={name ? hostLabel(target.host, target.runtime) : undefined} />
      )}
    </>
  );
}
