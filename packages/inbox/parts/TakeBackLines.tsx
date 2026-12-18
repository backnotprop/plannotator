import type { TakeBackState, useTakeBack } from '../takeBack';

/** Why a take-back did not happen, or (`held`) that it is on its way to the thread's linked computer. */
export function TakeBackLine({ state, id, held }: { state: TakeBackState | null; id: string; held: ReturnType<typeof useTakeBack>['held'] }) {
  if (state?.id !== id) return null;
  return held.view(state.line, (text) => (
    <p className="ib-error" role="status" data-take-back-line="">
      {text}
    </p>
  ));
}

export function TakeBackNote({ state }: { state: TakeBackState | null }) {
  if (!state?.note) return null;
  return (
    <p className="ib-takeback-note" role="status" data-take-back-note="">
      {state.note}
    </p>
  );
}
