import type { ComponentType } from 'react';
import { lazyPart, PanePart } from './lazyParts';
import { PhoneSidebarTrigger } from './shell/sidebar';

// Keep list, thread, Reply and Back in the entry. One import warms every other
// page below, including each lazyPart's synchronous path for the first visit.
const parts: (() => Promise<unknown>)[] = [];
export const preloadPages = () => Promise.all(parts.map((load) => load()));

function page<P extends object>(title: string, select: (pages: typeof import('./secondaryPages')) => ComponentType<P>) {
  const part = lazyPart(async () => ({ default: select(await import('./secondaryPages')) }));
  parts.push(part.preload);
  return function WindowPage(props: P) {
    return (
      <PanePart
        onFailed={part.retry}
        load={part.preload}
        loading={
          <section className="ib-listcol" aria-busy="true" data-page-loading="">
            <div className="ib-lhead">
              <PhoneSidebarTrigger />
              <h1>{title}</h1>
            </div>
            <div className="ib-lbody">
              <p className="ib-art-load" role="status">Loading {title}…</p>
            </div>
          </section>
        }
      >
        <part.Part {...props} />
      </PanePart>
    );
  };
}

export const SettingsPage = page('Settings', (m) => m.SettingsPage);
export const AccountsPage = page('Accounts', (m) => m.AccountsPage);
export const BoardPage = page('Board', (m) => m.BoardPage);
export const PullsPage = page('Reviews', (m) => m.PullsPage);
export const ReviewsOff = page('Reviews', (m) => m.ReviewsOff);
export const SheetPage = page('Reviews', (m) => m.SheetPage);
export const StackPage = page('Reviews', (m) => m.StackPage);
export const PullReview = page('Reviews', (m) => m.PullReview);
export const ScheduledRoute = page('Routines', (m) => m.ScheduledRoute);
