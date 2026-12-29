import { useEffect, useId, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { cutMiddle } from '../cutMiddle';
import { Icon } from '../icons';
import { threadFacts, type FactWords, type ThreadFactsInput } from './threadFacts';
import { ThreadSessionRows, type ThreadSessionRowsProps } from './ThreadSessionRows';
import './quietTop.css';

const NAME_KEEP = 32;
const PATH_KEEP = 36;

function Words({ words }: { words: FactWords }) {
  return (
    <>
      {words.map((part, i) => {
        if (typeof part === 'string') return part;
        const cut = cutMiddle(part.name, part.path ? PATH_KEEP : NAME_KEEP);
        return cut === part.name ? <bdi key={i}>{part.name}</bdi> : (
          <bdi key={i}>
            <span aria-hidden="true">{cut}</span>
            <span className="ib-sr">{part.name}</span>
          </bdi>
        );
      })}
    </>
  );
}

export type ThreadDetailsProps = ThreadFactsInput & { sessions: Omit<ThreadSessionRowsProps, 'threadId' | 'shown'> };

/** Details in a thread's ⋯ menu: one row that opens the facts under it, arrow at its right end; Enter or a press toggles. */
export function ThreadDetailsItem({ sessions, ...props }: ThreadDetailsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const partRef = useRef<HTMLDivElement>(null);
  // Opened at the foot of a phone's sheet, its facts would sit below the fold.
  useEffect(() => { if (open) partRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [open]);
  const facts = threadFacts(props);
  if (facts.length === 0) return null;
  return (
    <>
      <Menu.Separator className="ib-pm-sep" />
      <Menu.Item className="ib-pmi ib-tdx" label="Details" closeOnClick={false} aria-expanded={open} aria-controls={id} aria-describedby={id} onClick={() => setOpen((was) => !was)} data-thread-details-item="">
        <Icon name="info" size={15} />
        Details
        <span className="ib-zsub">
          <Icon name={open ? 'chevU' : 'chevD'} size={13} />
        </span>
      </Menu.Item>
      <div ref={partRef} hidden={!open} data-thread-details="">
        <div id={id} className="ib-tdx-facts">
          {facts.map((fact, i) => (
            <div key={i} data-thread-fact="" data-path={fact.some((part) => typeof part !== 'string' && part.path) ? '' : undefined}>
              <Words words={fact} />
            </div>
          ))}
        </div>
        <ThreadSessionRows threadId={props.thread.thread_id} {...sessions} shown={open} />
      </div>
    </>
  );
}
