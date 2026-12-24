import type { ReactNode } from 'react';
import type { InboxMessage } from '@plannotator/core/inbox-types';

export function CommandResult({ result, children }: { result: NonNullable<InboxMessage['command_result']>; children: ReactNode }) {
  return (
    <details className="ib-cmdout" data-command-result="" data-ok={result.ok ? 'true' : 'false'}>
      <summary>{result.ok ? `Ran /${result.name}` : `/${result.name} failed`}</summary>
      {children}
    </details>
  );
}
