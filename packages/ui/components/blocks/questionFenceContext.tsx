/**
 * How a question card draws a fence that is a drawing or a page, for a host that provides it (`QuestionFences`, which
 * `Viewer` wraps its document in). A slot, so the card's own import graph carries none of the diagram engine: a
 * surface that renders markdown without the Viewer (the code review app) is unchanged.
 */
import { createContext, type ReactNode } from 'react';
import type { Block } from '../../types';

/** Draws `block`, or answers null for a fence that stays code. `id` is unique on the page (a diagram needs one). */
export type QuestionFenceRenderer = (block: Block, id: string) => ReactNode | null;

export const QuestionFenceContext = createContext<QuestionFenceRenderer | null>(null);
