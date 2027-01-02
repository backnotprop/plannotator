import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImageAnnotator } from '@plannotator/ui/components/ImageAnnotator';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { isTouchPhone } from '../phone';
import type { ComposeFile } from './ComposeFiles';

interface DraftMarkup {
  key: string;
  src: string;
  name: string;
  button: HTMLButtonElement;
  host: Element;
  touchPhone: boolean;
  accepted: boolean;
}

/** A reply's own, not-yet-sent picture. A drawing is another file in the same draft; the source stays attached. */
export function DraftImageTile({ file, onAttachFiles }: { file: ComposeFile; onAttachFiles: (files: FileList) => void }) {
  const [drawing, setDrawing] = useState<DraftMarkup | null>(null);
  const active = useRef<DraftMarkup | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const latest = useRef({ file, onAttachFiles });
  latest.current = { file, onAttachFiles };
  const stillHere = (edit: DraftMarkup) => latest.current.file.key === edit.key && latest.current.file.state === 'done' && latest.current.file.preview === edit.src;
  const closeDrawing = (edit: DraftMarkup) => {
    if (active.current !== edit) return;
    active.current = null;
    setDrawing(null);
    requestAnimationFrame(() => { if (edit.button.isConnected) edit.button.focus({ preventScroll: true }); });
  };
  // A restored/replaced draft or a switch to another thread cannot gain a late canvas encoding from this one.
  useLayoutEffect(() => {
    if (drawing && !stillHere(drawing)) closeDrawing(drawing);
  }, [drawing, file]);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!drawing || !dialog) return;
    // This is the top layer even over a floating or full-screen reply. A drawing's keys never send the draft beneath it.
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [drawing]);
  useLayoutEffect(() => () => { active.current = null; }, []);
  const markUp = (button: HTMLButtonElement) => {
    if (!file.preview || file.state !== 'done') return;
    const edit = { key: file.key, src: file.preview, name: file.name.replace(/\.[^.]+$/, '') + ' - marked up', button, host: button.closest('.pn-inbox') ?? document.body, touchPhone: isTouchPhone(), accepted: false };
    active.current = edit;
    setDrawing(edit);
  };
  return <>
    <Tip content="Mark up image">
      <button type="button" className="ib-fi ib-thumb ib-cp-markup" data-compose-markup="" aria-label={`Mark up ${file.name}`} onClick={event => markUp(event.currentTarget)}>
        <img src={file.preview ?? undefined} alt="" draggable={false} />
        <span className="ib-cp-markup-pen" aria-hidden="true"><Icon name="pen" size={11} /></span>
      </button>
    </Tip>
    {drawing && stillHere(drawing) && createPortal(
      <dialog
        ref={dialogRef}
        className="ib-cp-markup-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Mark up ${file.name}`}
        onCancel={event => { event.preventDefault(); event.stopPropagation(); closeDrawing(drawing); }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            if (event.defaultPrevented || event.nativeEvent.isComposing) return;
            event.preventDefault();
            closeDrawing(drawing);
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); }
        }}
        onMouseDown={event => event.stopPropagation()}
        onPaste={event => event.stopPropagation()}
        onDragOver={event => { event.preventDefault(); event.stopPropagation(); }}
        onDrop={event => { event.preventDefault(); event.stopPropagation(); }}
      >
        <ImageAnnotator
          imageSrc={drawing.src}
          isOpen
          initialName={drawing.name}
          escapeCancels
          zoomable={drawing.touchPhone || undefined}
          hint={<><kbd className="ib-markkey">Enter</kbd> or ✓ adds a marked-up copy · <kbd className="ib-markkey">Esc</kbd> cancels</>}
          onClose={() => closeDrawing(drawing)}
          onAccept={async (blob, hasDrawings, name) => {
            if (!hasDrawings || drawing.accepted || active.current !== drawing || !stillHere(drawing)) return;
            drawing.accepted = true;
            // The existing attachment path owns uploading, draft saves and the destination machine. No extra write path.
            const list = new DataTransfer();
            list.items.add(new File([blob], `${name.replace(/\.png$/i, '')}.png`, { type: 'image/png' }));
            latest.current.onAttachFiles(list.files);
          }}
        />
      </dialog>,
      drawing.host,
    )}
  </>;
}
