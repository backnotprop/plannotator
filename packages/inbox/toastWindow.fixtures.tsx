/** The window's toast for a test that draws one part of the window: its own store and its own host, on the page. */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createWindowToast, type ToastWords } from './app/useWindowToast';
import { ToastHost } from './components/ToastHost';

export function toastWindow() {
  const page = document.createElement('div');
  page.className = 'pn-inbox';
  document.body.appendChild(page);
  const toasts = createWindowToast(() => {});
  const root = createRoot(page.appendChild(document.createElement('div')));
  act(() => root.render(<ToastHost toasts={toasts} root={{ current: page }} phone={false} covered={false} />));
  return {
    onToast: (toast: ToastWords | null, id?: number) => (toast ? toasts.show(toast) : toasts.dismiss(id)),
    toasts,
    stop: () => {
      act(() => toasts.clear());
      act(() => root.unmount());
      page.remove();
    },
  };
}
