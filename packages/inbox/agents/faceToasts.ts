/**
 * What the window's toast says about agents' faces (App.tsx hears it here): a linked machine's refusal of a face or a
 * save that waits for it (agentFaces.ts), and "A Pokémon"'s news (randomSetFace.ts). App imports the faces' readers
 * from here too, so its own list of imports stays as it was.
 */
import type { InboxToastModel } from '../components/Toast';
import { errorToast } from '../toastError';
import { onAgentFaceRefused } from './agentFaces';
import { onRandomFaceNews, type RandomFaceNews } from './randomSetFace';

export { hearAgentFacesEvent, onAgentFaceRefused, readAgentFaces } from './agentFaces';

type Toast = Omit<InboxToastModel, 'id'>;

/** The toast for a press of "A Pokémon": what the agent is now, or why it is not. */
export function randomFaceToast(news: RandomFaceNews, dismiss: () => void): Toast {
  // "Check the connection." only when it was the link: not when the site no longer has the set or the icon.
  if (!news.ok) return { icon: 'warn', lead: `Couldn't get a ${news.set}`, ...(news.unreachable ? { detail: 'Check the connection.' } : {}), action: { label: 'Try again', onPress: news.again } };
  return {
    icon: 'check',
    art: news.art,
    lead: `${news.agent} is now ${news.name}`,
    phoneLead: `${news.agent} is ${news.name}`,
    action: { label: 'Another', onPress: news.another },
    more: {
      label: 'Choose…',
      onPress: () => {
        dismiss();
        news.choose();
      },
    },
    onUndo: () => {
      dismiss();
      news.undo();
    },
  };
}

/** Hear both while App is up; the cleanup takes both away. */
export function hearAgentFaceToasts(show: (toast: Toast) => void, dismiss: () => void): () => void {
  onAgentFaceRefused((cause) => show(errorToast(cause, 'The picture did not change.')));
  onRandomFaceNews((news) => show(randomFaceToast(news, dismiss)));
  return () => {
    onAgentFaceRefused(null);
    onRandomFaceNews(null);
  };
}
