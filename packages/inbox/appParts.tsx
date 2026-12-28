/**
 * The window's parts drawn only after a press (a dialog, a full-window review, Decisions, the activity chart): each its own chunk,
 * warmed once the list is drawn (lazyParts.tsx `pressPart`), so the window's first script is the list, the thread and Reply.
 */
import type { ComponentProps } from 'react';
import { pressPart } from './lazyParts';
import type { ComposeDialog as Compose } from './compose/ComposeDialog';
import type { ReviewPane as Review } from './components/ReviewPane';
import type { DecisionMode as Decisions } from './decisions/DecisionMode';
import type { ActivityChart as Activity } from './components/ActivityChart';

export const ComposeDialog = pressPart<ComponentProps<typeof Compose>>(() => import('./compose/ComposeDialog').then((mod) => ({ default: mod.ComposeDialog })), { label: 'New message', onEscape: (props) => props.onClose() });
export const ReviewPane = pressPart<ComponentProps<typeof Review>>(() => import('./components/ReviewPane').then((mod) => ({ default: mod.ReviewPane })));
export const DecisionMode = pressPart<ComponentProps<typeof Decisions>>(() => import('./decisions/DecisionMode').then((mod) => ({ default: mod.DecisionMode })));
export const ActivityChart = pressPart<ComponentProps<typeof Activity>>(() => import('./components/ActivityChart').then((mod) => ({ default: mod.ActivityChart })));
