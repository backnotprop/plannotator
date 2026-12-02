import { useCallback, useState } from 'react';
import { storage } from '@plannotator/ui/utils/storage';

/**
 * A switch this browser keeps in a cookie of the Inbox's own (the sidebar open or closed, "Hide offline machines"):
 * read once as the window starts (`read` says how the cookie's value reads), written on every change.
 */
export function useCookieSwitch(cookie: string, read: (value: string | null) => boolean): [boolean, (next: boolean) => void] {
  const [on, setOn] = useState(() => read(storage.getItem(cookie)));
  const change = useCallback(
    (next: boolean) => {
      setOn(next);
      storage.setItem(cookie, String(next));
    },
    [cookie],
  );
  return [on, change];
}
