import { createContext, type ComponentType, type RefObject } from 'react';

/** The host's tools for a field the person answers in (the Inbox's mic), drawn right after it in one positioned box. */
export interface QuestionFieldToolsProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  /** Words are on their way into the field: the button under it that takes them waits. Keep it the same function. */
  onBusyChange?: (busy: boolean) => void;
}

export const QuestionOtherToolsContext = createContext<ComponentType<QuestionFieldToolsProps> | null>(null);

export const QuestionOtherToolsProvider = QuestionOtherToolsContext.Provider;
