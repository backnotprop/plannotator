import type { InboxMessage } from '@plannotator/core/inbox-types';

/** What an agent command printed, folded under "Ran /name"; a failure says so in the same line. */
export function CommandResult({ result, text }: { result: NonNullable<InboxMessage['command_result']>; text: string }) {
  return (
    <details className="ib-cmdout" data-command-result="" data-ok={result.ok ? 'true' : 'false'}>
      <summary>{result.ok ? `Ran /${result.name}` : `/${result.name} failed`}</summary>
      <pre>{text}</pre>
    </details>
  );
}
