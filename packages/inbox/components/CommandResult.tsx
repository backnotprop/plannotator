import type { InboxMessage } from '@plannotator/core/inbox-types';

export function CommandResult({ result, text }: { result: NonNullable<InboxMessage['command_result']>; text: string }) {
  return (
    <details className="ib-cmdout" data-command-result="" data-ok={result.ok ? 'true' : 'false'}>
      <summary>{result.ok ? `Ran /${result.name}` : `/${result.name} failed`}</summary>
      <pre>{text}</pre>
    </details>
  );
}
