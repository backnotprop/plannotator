import type { ReactNode } from 'react';
import { HeldLine, type HeldMachine } from './heldWrite';

/**
 * The line under a thread's reply box. A failure is an error: red, `role="alert"`. A held write did not fail: it is a
 * status (HeldLine), announced by the pane's polite region (`useHeldWrite().live`), not by this line. A refusal that
 * takes the status's place is a new element, so it is a new alert, as any failure is.
 */
export function FootLine(props: { line: ReactNode; held: boolean; machine: HeldMachine; above: boolean; updateFor: string | null; onUpdate?: (machine: string) => void; details: string | null; extra: ReactNode }) {
  if (props.held && typeof props.line === 'string') return <HeldLine text={props.line} machine={props.machine} at={props.above ? 'above' : 'below'} />;
  const updateFor = props.updateFor;
  return (
    <div className="ib-error" role="alert" data-foot-error={props.above ? 'above' : undefined}>
      {props.line}
      {updateFor !== null && (
        <>
          {' · '}
          <button type="button" className="ib-errup" data-error-update={updateFor} onClick={() => props.onUpdate?.(updateFor)}>
            Update
          </button>
        </>
      )}
      {/* A failed Send's own words (a path, the Inbox's message), one press away (decision D3). */}
      {props.details && (
        <details className="ib-errd" data-error-details="">
          <summary>Details</summary>
          <span className="ib-errd-t">{props.details}</span>
        </details>
      )}
      {props.extra}
    </div>
  );
}
