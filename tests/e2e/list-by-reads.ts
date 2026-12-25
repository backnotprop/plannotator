import type { BrowserContext, Page } from '@playwright/test';

/**
 * The window's event stream carries no list, so every list it takes is a read: for a spec that answers those reads
 * itself (`page.route` on /api/inbox/threads), which a list on a frame would pass by. Before the page opens.
 */
export async function listByReads(target: Page | BrowserContext): Promise<void> {
  await target.route((url) => url.pathname === '/api/inbox/events', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.delete('list');
    return route.continue({ url: url.href });
  });
  await target.route((url) => url.pathname === '/api/inbox/window', (route) => {
    const { list: _list, ...report } = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    return route.continue({ postData: JSON.stringify(report) });
  });
}
