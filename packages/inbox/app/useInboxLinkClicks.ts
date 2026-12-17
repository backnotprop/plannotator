import { useEffect } from 'react';
import { inOverlay } from '../shortcuts/guards';
import { openPaneUnsaved } from '../components/AttachmentPane';
import { isNewTabClick } from '@plannotator/ui/components/LocalLinkContext';
import { openWorkerLink } from '../coordinator/workerLinks';

/** All Inbox links share the same browser and unsaved-comment rules, including worker tabs. */
export function useInboxLinkClicks(inboxLink: (href: string) => (() => void) | null) {
  // Capture: ui's anchors would use the click first. They draw every full URL as a new tab, and a bare `#thread=` as a
  // heading link that finds no heading.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const link = event.target.closest('a[href]');
      // `data-local-link`: a link to an attached file, whose own click opens it as its tile does.
      if (!(link instanceof HTMLAnchorElement) || link.hasAttribute('download') || link.hasAttribute('data-local-link')) return;
      const open = inboxLink(link.getAttribute('href') ?? '');
      if (!open) return;
      if (isNewTabClick(event) || event.altKey) {
        // The browser's own new tab, which ui's handler on a bare `#thread=` link would cancel.
        event.stopPropagation();
        return;
      }
      // Over a dialog the screen would change out of sight, and a comment not saved yet would go with its file: a new tab keeps both.
      // The pane's own question (saved words compared), so a comment opened for editing and not changed is not unsaved.
      // Here a new tab keeps the comment; a link inside an attached HTML page goes through the pane, which keeps the words as the file's draft.
      if (link.closest('dialog') || inOverlay(link) || openPaneUnsaved()) {
        if (link.target) return;
        event.preventDefault();
        event.stopPropagation();
        window.open(link.href, '_blank', 'noopener,noreferrer');
        return;
      }
      event.preventDefault();
      if (!openWorkerLink(link)) open();
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [inboxLink]);
}
