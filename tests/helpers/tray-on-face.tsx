import { useRef, useState } from 'react';
import { ReactionTray, type ReactionTrayProps } from '../../packages/inbox/components/ReactionTray';

/** The reaction tray as a message's face opens it (thread/MessageReactHost.tsx): mounted by the first press, opened by each. */
export function TrayOnFace(props: Omit<ReactionTrayProps, 'anchor' | 'openRequest'>) {
  const face = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState(0);
  return (
    <>
      <button type="button" ref={face} data-test-face="" onClick={() => setAsked((n) => n + 1)}>
        React
      </button>
      {asked > 0 && <ReactionTray {...props} anchor={face} openRequest={asked} />}
    </>
  );
}
