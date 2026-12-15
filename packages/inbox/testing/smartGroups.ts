/**
 * For a test written for Smart groups, the list's default until Simple list took its place (listView.ts, 2026-12-15):
 * imported for its effect, this page has picked Smart groups, as a person does in the ⋮ menu. The pick is held in
 * memory (happy-dom's about:blank keeps no cookies); every other key stays a cookie, as the default backend keeps it.
 */
import { setStorageBackend } from '@plannotator/ui/utils/storage';
import { LIST_VIEW_COOKIE } from '../listView';

let view: string | null = 'grouped';
const escaped = (key: string) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

setStorageBackend({
  getItem: (key) => {
    if (key === LIST_VIEW_COOKIE) return view;
    const match = document.cookie.match(new RegExp(`(?:^|; )${escaped(key)}=([^;]*)`));
    return match ? decodeURIComponent(match[1]!) : null;
  },
  setItem: (key, value) => {
    if (key === LIST_VIEW_COOKIE) view = value;
    else document.cookie = `${key}=${encodeURIComponent(value)}; path=/; max-age=31536000; SameSite=Lax`;
  },
  removeItem: (key) => {
    if (key === LIST_VIEW_COOKIE) view = null;
    else document.cookie = `${key}=; path=/; max-age=0`;
  },
});
