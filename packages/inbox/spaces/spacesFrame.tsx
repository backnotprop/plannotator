/**
 * The Spaces page's frames while its chunk or a space's first read is on the way: the same columns, widths and heads
 * as the page draws (SpacesPage.tsx), so nothing moves when it swaps in. `failed`: the chunk did not load (the list's
 * own words for a failed read); the next press of Spaces tries again.
 */
import { PhoneSidebarTrigger } from '../shell/sidebar';

export const SpacesFrame = ({ failed = false }: { failed?: boolean }) => (
  <>
    <div className="ib-spc-list" aria-busy={failed ? undefined : true}>
      <div className="ib-lhead ib-spc-head">
        <PhoneSidebarTrigger />
        <h1>Spaces</h1>
      </div>
      {failed && <p className="ib-spc-quiet">Spaces could not be read.</p>}
    </div>
    <div className="ib-spc-none">Nothing open</div>
  </>
);

export const SpaceFrame = () => (
  <div className="ib-spc" aria-busy="true">
    <section className="ib-spc-state">
      <div className="ib-phead ib-spc-head">
        <PhoneSidebarTrigger />
      </div>
    </section>
    <section className="ib-spc-side">
      <div className="ib-phead ib-spc-head ib-spc-tabs" />
    </section>
  </div>
);
