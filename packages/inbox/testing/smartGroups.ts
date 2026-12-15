/**
 * For a test written for Smart groups, the list's default until Simple list took its place (listView.ts, 2026-12-15):
 * imported for its effect, this page has picked Smart groups, as a person does in the ⋮ menu. The page's storage is
 * kept in memory for the file (happy-dom's about:blank holds no cookies), starting with that pick.
 */
import { setStorageBackend } from '@plannotator/ui/utils/storage';
import { LIST_VIEW_COOKIE } from '../listView';

const kept = new Map<string, string>([[LIST_VIEW_COOKIE, 'grouped']]);
setStorageBackend({ getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value), removeItem: (key) => void kept.delete(key) });
