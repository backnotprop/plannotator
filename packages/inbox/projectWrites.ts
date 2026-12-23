import type { InboxAgent } from '@plannotator/core/inbox-types';
import { apiPost, inboxApi, InboxHeldError } from './api';
import { saveAgentName } from './agents/saveAgentName';
import { formatCount } from './format';
import { projectUrl } from './inboxUrl';
import { pictureFromFile, type ProjectIconPick } from './projectPictures';
import { errorToast } from './toastError';
import type { InboxToastModel } from './components/Toast';
import type { ListModel } from './api';
import { because } from './readCauses';

interface ProjectWritesHost {
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  dismissToast: () => void;
  refreshList: (adopt: boolean) => Promise<unknown>;
  say: (text: string) => void;
  latestRef: { readonly current: ListModel | null };
}

export function projectWrites({ showToast, dismissToast, refreshList, say, latestRef }: ProjectWritesHost) {
  const renameProject = async (projectId: string, name: string | null): Promise<boolean> => {
    try {
      await inboxApi.renameProject(projectId, name);
    } catch (cause) {
      showToast(errorToast(cause, 'The name did not change.'));
      // Held for a linked machine that is away: it is sent when that machine is back, so the field closes (as a thread's).
      return cause instanceof InboxHeldError;
    }
    because('own-act'); await refreshList(false);
    const now = latestRef.current?.projects.find((p) => p.id === projectId)?.name;
    say(name === null ? `Name reset${now ? ` to ${now}` : ''}.` : `Renamed to ${name}.`);
    return true;
  };

  const renameAgent = (agent: InboxAgent, name: string | null, own: string): Promise<boolean> => saveAgentName(agent, name, own, { showToast, say });

  /** Set icon…: a picture file, null (Remove picture), or `{ look }`, the icon picked in its dialog. */
  const setProjectPicture = async (projectId: string, pick: ProjectIconPick): Promise<boolean> => {
    if (pick && 'look' in pick) {
      try {
        await apiPost<{ project: unknown }>(projectUrl(projectId, '/picture'), { look: pick.look });
      } catch (cause) {
        showToast(errorToast(cause, 'That was not saved.'));
        return false;
      }
      because('own-act'); await refreshList(false);
      return true;
    }
    const file = pick;
    try {
      const read = file ? await pictureFromFile(file) : { picture: null };
      if ('refused' in read) {
        showToast({ icon: 'warn', lead: read.refused, wrap: true });
        return false;
      }
      await inboxApi.setProjectPicture(projectId, read.picture);
    } catch (cause) {
      showToast(errorToast(cause, 'The picture did not change.'));
      return false;
    }
    because('own-act'); await refreshList(false);
    return true;
  };

  const combineProjects = async (pairs: readonly { from: string; into: string; intoName: string }[]): Promise<string | null> => {
    const write = async (steps: readonly { project: string; into: string | null }[]) => {
      const done: { project: string; into: string | null }[] = [];
      for (const step of steps) {
        try {
          await inboxApi.combineProject(step.project, step.into);
          done.push(step);
        } catch (cause) {
          return { done, failed: cause };
        }
      }
      return { done, failed: null };
    };
    const { done, failed } = await write(pairs.map((pair) => ({ project: pair.from, into: pair.into })));
    because('own-act'); await refreshList(false);
    const failure = failed === null ? null : failed instanceof Error ? failed.message : 'The projects did not change.';
    if (done.length === 0) {
      showToast(errorToast(failed, 'The projects did not change.'));
      return failure;
    }
    const lead = done.length === 1 ? `Combined into ${pairs[0]!.intoName}` : `Combined ${formatCount(done.length)} projects`;
    const undo = done.map((step) => ({ project: step.project, into: null }));
    showToast({
      icon: 'check',
      lead,
      onUndo: () => {
        void (async () => {
          const back = await write(undo);
          because('own-act'); await refreshList(false);
          if (back.failed !== null) {
            showToast(errorToast(back.failed, 'The projects did not change.'));
            return;
          }
          dismissToast();
          say('Combine undone.');
        })();
      },
    });
    say(`${lead}.`);
    return failure;
  };
  return { renameProject, renameAgent, setProjectPicture, combineProjects };
}
