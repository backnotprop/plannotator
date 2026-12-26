import { useState } from 'react';
import { usePersonHere } from '../personHere';
import { createPanesOnScreen, type PanesOnScreen } from './onScreen';

export function usePanesOnScreen(openThread: () => string | null): {
  panesOnScreen: PanesOnScreen;
  shown: { threadOnScreen: (threadId: string) => boolean; personSees: (threadId: string, messageId: string) => boolean };
} {
  const [panesOnScreen] = useState(createPanesOnScreen);
  const personHere = usePersonHere();
  return {
    panesOnScreen,
    shown: {
      threadOnScreen: (threadId) => panesOnScreen.shows(threadId) && openThread() === threadId,
      personSees: (threadId, messageId) => personHere() && openThread() === threadId && panesOnScreen.showsMessage(threadId, messageId),
    },
  };
}
