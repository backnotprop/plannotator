/**
 * The thread name New message suggests from its words and files (`suggestThreadName`), without the threads the words
 * mention (`topicWords`): worked out a moment after typing stops, and at once for a Send (`suggestNow`). The
 * same name again changes nothing on screen.
 */
import { useEffect, useRef, useState } from 'react';
import type { InboxDraft } from '@plannotator/core/inbox-types';
import { suggestThreadName, topicWords } from './model';

export function useSuggestedName(wordsOf: (text: string) => string, body: string, files: readonly { name: string }[], opened: InboxDraft['mentions']) {
  const names = files.map((file) => file.name).join('\n');
  /** The threads the words mention now: the dialog keeps them current. */
  const mentioned = useRef(opened);
  const suggestNow = () => suggestThreadName(wordsOf(topicWords(body, mentioned.current)), names ? names.split('\n') : []);
  const [suggested, setSuggested] = useState(suggestNow);
  useEffect(() => {
    const timer = setTimeout(() => setSuggested(suggestNow()), 250);
    return () => clearTimeout(timer);
  }, [body, names]);
  return { suggested, suggestNow, mentioned };
}
