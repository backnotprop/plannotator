import { useState } from 'react';
import { usePersonHere } from '../personHere';
import { createPanesOnScreen, type PanesOnScreen } from './onScreen';

export function usePanesOnScreen(openThread: () => string | null): {
  panesOnScreen: PanesOnScreen;
  shown: { threadOnScreen: (threadId: string) => boolean; personSees: (threadId: string, messageId: string) => boolean; personActed: () => boolean };
} {
  const [panesOnScreen] = useState(createPanesOnScreen);
  const person = usePersonHere();
  return {
    panesOnScreen,
    shown: {
      threadOnScreen: (threadId) => panesOnScreen.shows(threadId) && openThread() === threadId,
      personSees: (threadId, messageId) => person.here() && openThread() === threadId && panesOnScreen.showsMessage(threadId, messageId),
      personActed: person.acted,
    },
  };
}
