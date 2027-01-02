import type { UnsentSheetComment } from '@plannotator/ui/components/sheet/SheetViewer';

/** Comments not sent whose cells left the spreadsheet, in the comments column: what each was on, its words, and what to do with it. */
export function UnsentComments({ unsent, onFinish, onDiscard }: { unsent: readonly UnsentSheetComment[]; onFinish: (key: string) => void; onDiscard: (key: string) => void }) {
  return (
    <section className="ib-unsent" aria-label="Unsent comments">
      {unsent.map(({ key, on, text, images }) => (
        <div key={key} className="ib-earlier-item" data-unsent-comment="">
          <p className="ib-earlier-q">{on}</p>
          <p className="ib-earlier-t">{text || (images.length === 1 ? '1 picture' : `${images.length} pictures`)}</p>
          <div className="ib-unsent-acts">
            <span className="ib-unsent-tag">Unsent</span>
            <button type="button" className="ib-btn ib-sm" onClick={() => onDiscard(key)}>
              Discard
            </button>
            <button type="button" className="ib-btn ib-sm" onClick={() => onFinish(key)}>
              Finish
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
