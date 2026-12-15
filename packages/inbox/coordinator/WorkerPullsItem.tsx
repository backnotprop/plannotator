import { useContext, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { WorkerHeader } from './workerHeader';

/** Reuse the live PR button and its sheet, including linked threads and Add a pull request. */
export function WorkerPullsItem({ trigger }: { trigger: RefObject<HTMLElement | null> }) {
  const worker = useContext(WorkerHeader);
  const button = worker?.slot?.querySelector<HTMLButtonElement>('[data-pr-button]');
  if (!worker?.tight || !button) return null;
  return (
    <Menu.Item className="ib-pmi" label="Pull requests" onClick={() => {
      trigger.current?.focus({ preventScroll: true });
      button.click();
    }}>
      <Icon name="pullRequest" size={15} />Pull requests <span>{button.dataset.prN}</span>
    </Menu.Item>
  );
}
