/** Super threads' dialogs, as App mounts them once (SuperDialog.tsx): nothing while the switch is off or none is asked for. */
import { useEffect } from 'react';
import type { InboxToastModel, ToastShown } from '../components/Toast';
import { pressPart } from '../lazyParts';
import { errorToast } from '../toastError';
import { useSuperDialogAsk, type SuperDialogAsk } from './dialogState';
import { useSuperOn } from './superOn';
import { onSuperHeld } from './superStore';

/** The window's one toast (App's): a delete's Undo. */
type Toast = (toast: Omit<InboxToastModel, 'id'> | null) => ToastShown;

const SuperDialogFor = pressPart<{ ask: SuperDialogAsk; onToast?: Toast }>(() => import('./SuperDialog').then((mod) => ({ default: mod.SuperDialogFor })));

export function SuperDialogHost({ onToast }: { onToast?: Toast }) {
  const on = useSuperOn();
  const ask = useSuperDialogAsk();
  // A change held for an away computer says it waits, as a routine's does.
  useEffect(() => {
    onSuperHeld(onToast ? (cause) => onToast(errorToast(cause, '')) : null);
    return () => onSuperHeld(null);
  }, [onToast]);
  if (!on || !ask) return null;
  return <SuperDialogFor ask={ask} onToast={onToast} />;
}
