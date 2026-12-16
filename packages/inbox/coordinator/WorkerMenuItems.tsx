import { useContext, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { stepsButtonList, stepsCount } from '../steps/model';
import { ListCheckGlyph } from '../threadPane/ListCheckGlyph';
import { WorkerHeader } from './workerHeader';

export interface WorkerSteps {
  lists: readonly InboxStepsWire[];
  pane: RefObject<HTMLElement | null>;
}

/** Open the selected worker’s own panels, keeping their live state and machine routing. */
export function WorkerMenuItems({ trigger, steps }: { trigger: RefObject<HTMLElement | null>; steps?: WorkerSteps }) {
  const worker = useContext(WorkerHeader);
  if (!worker?.slot) return null;
  const pulls = worker.tight && worker.slot.querySelector<HTMLButtonElement>('[data-pr-button]');
  const list = steps && stepsButtonList(steps.lists);
  const checklist = steps?.pane.current?.querySelector<HTMLButtonElement>('[data-steps-button]');
  const open = (button: HTMLButtonElement) => {
    trigger.current?.focus({ preventScroll: true });
    button.click();
  };
  return (
    <>
      {pulls && (
        <Menu.Item className="ib-pmi" label="Pull requests" onClick={() => open(pulls)}>
          <Icon name="pullRequest" size={15} />Pull requests <span>{pulls.dataset.prN}</span>
        </Menu.Item>
      )}
      {list && checklist && (
        <Menu.Item className="ib-pmi" label="Steps" onClick={() => open(checklist)}>
          <ListCheckGlyph size={15} />Steps <span>{stepsCount(list).text}</span>
        </Menu.Item>
      )}
    </>
  );
}
