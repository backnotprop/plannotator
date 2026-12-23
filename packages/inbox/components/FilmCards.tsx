import { inboxVideoWhen } from '@plannotator/core/inbox-types';
import { getImageSrc } from '@plannotator/ui/components/ImageThumbnail';
import type { Annotation } from '@plannotator/ui/types';
import { Icon } from '../icons';
import { markupOf } from '../markup';

/** A phone's comments under the film or the recording, by their moment. */
export function FilmCards({ comments, selectedId, onOpen }: { comments: readonly Annotation[]; selectedId: string | null; onOpen: (annotation: Annotation) => void }) {
  return (
    <div className="ib-vlist" data-video-list="">
      <div className="ib-vlbl">Comments</div>
      {comments.map((annotation) => {
        const image = markupOf(annotation);
        return (
          <button key={annotation.id} type="button" className={`ib-vcard${annotation.id === selectedId ? ' ib-on' : ''}`} onClick={() => onOpen(annotation)} data-video-card={annotation.id}>
            <span className="ib-vtop">
              <span className="ib-vtime">{inboxVideoWhen(annotation)}</span>
              {image && (
                <span className="ib-vframe">
                  <img src={getImageSrc(image.path)} alt="" />
                  {/marked up$/.test(image.name) && (
                    <span className="ib-vpen" aria-hidden="true">
                      <Icon name="pen" size={9} />
                    </span>
                  )}
                </span>
              )}
            </span>
            <span className="ib-vtext">{annotation.text}</span>
          </button>
        );
      })}
    </div>
  );
}
