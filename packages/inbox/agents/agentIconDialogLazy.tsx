import type { ComponentProps } from 'react';
import { pressPart } from '../lazyParts';
import type { AgentIconDialog as Dialog } from './AgentIconDialog';

/** The agent icon dialog (AgentIconDialog.tsx, its sets and own pictures): loaded after a press, warmed once the window settles. */
export const AgentIconDialog = pressPart<ComponentProps<typeof Dialog>>(() => import('./AgentIconDialog').then((mod) => ({ default: mod.AgentIconDialog })));
