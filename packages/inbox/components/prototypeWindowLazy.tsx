import type { ComponentProps } from 'react';
import { pressPart } from '../lazyParts';
import type { PrototypeWindow as Window } from './PrototypeWindow';

/** A question's prototypes in one full window (PrototypeWindow.tsx, with the HTML viewer): loaded after a press. */
export const PrototypeWindow = pressPart<ComponentProps<typeof Window>>(() => import('./PrototypeWindow').then((mod) => ({ default: mod.PrototypeWindow })));
