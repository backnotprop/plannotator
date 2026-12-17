/** PROTOTYPE: a file under "Based on", full screen over the decision. */
import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { inboxApi } from '../api';
import { attachmentPictureUrl } from '../choicePictures';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { Icon } from '../icons';

export function DecideFile({ threadId, id, close }: { threadId: string; id: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const file = useQuery({
    queryKey: ['decide-file', threadId, id],
    queryFn: async () => {
      const list = await inboxApi.attachments(threadId);
      const found = [...list.attachments, ...(list.inline_images ?? [])].find(a => a.id === id);
      return { found, view: found && found.kind !== 'image' ? await inboxApi.view(id, 'current') : null };
    },
  });
  const { found, view } = file.data ?? {};
  return <dialog ref={dialog} className="ib-decide-file" aria-label={found?.name ?? 'File'} onClose={close}>
    <header><b>{found?.name}</b><button type="button" className="ib-decide-act" aria-label="Close file" onClick={close}><Icon name="close" size={17} /></button></header>
    <div>
      {found?.kind === 'image' ? <img src={attachmentPictureUrl(id)} alt={found.name} />
        : view?.html ? <iframe title={found?.name} sandbox="allow-scripts" srcDoc={view.html} />
        : view ? <ContextMarkdown className="ib-body" markdown={view.text} /> : <p role="status">{file.isError ? 'Couldn’t open this file.' : 'Opening…'}</p>}
    </div>
  </dialog>;
}
