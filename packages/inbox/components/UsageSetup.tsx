import { useEffect, useRef, useState } from 'react';
import { inboxHostName } from '@plannotator/core/inbox-types';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { HostMark, Icon } from '../icons';
import { foldUsageSetup, type useUsageSetup } from '../useUsageSetup';

function Command({ value }: { value: string }) {
  const [status, set] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => set(''), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button
      type="button"
      className="ib-uo-command"
      aria-label={status || 'Copy ' + value}
      title={'Copy ' + value}
      onClick={async () => set((await copyTextToClipboard(value)) ? 'Copied' : 'Copy failed')}
    >
      <code>{value}</code>
      <Icon name={status === 'Copied' ? 'check' : 'copy'} size={15} />
      <span role="status" className={status === 'Copy failed' ? undefined : 'sr-only'}>
        {status}
      </span>
    </button>
  );
}

const numbers = ['No', 'One', 'Two', 'Three', 'Four', 'Five'];
export function UsageSetup({ setup, enable, error }: { setup: ReturnType<typeof useUsageSetup>; enable?: () => Promise<void>; error?: string | null }) {
  const { steps, later, first } = setup;
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useEffect(() => {
    if (restore.current) toggle.current?.focus({ preventScroll: true });
    restore.current = false;
  }, [later]);
  function fold() {
    restore.current = toggle.current?.matches(':focus-visible') ?? false;
    foldUsageSetup(!later);
  }
  if (!steps.length) return null;
  const count = new Set(steps.map((s) => s.tool)).size;
  const agents = count === 1 ? 'agent' : 'agents';
  return (
    <section aria-label="Set up usage" className="ib-uo" data-full={first || undefined}>
      {later ? (
        <button type="button" className="ib-uo-reopen" ref={toggle} aria-expanded={false} onClick={fold}>
          <Icon name="chevR" size={14} />
          Set up usage for {count} {agents}
        </button>
      ) : (
        <>
          <div className="ib-uo-head">
            <h2>{first ? 'See your agents’ limits' : 'Set up usage'}</h2>
            <button type="button" className="ib-uo-later" ref={toggle} aria-expanded onClick={fold}>
              {first ? 'Not now' : 'Hide'}
            </button>
          </div>
          {first && (
            <p>
              {count === 1
                ? 'This agent is already in your Inbox.'
                : (numbers[count] ?? count) + (steps.every(step => step.wrote) ? ' agents have written to your Inbox.' : ' agents are already in your Inbox.') + ' Choose whose usage to show here.'}
            </p>
          )}
          <div className="ib-uo-rows">
            {steps.map(({ tool, computer, key, text, command, action }) => (
              <div key={key} data-ov-tool={tool} data-usage-step={key} className="ib-uo-row">
                <HostMark host={tool} />
                <div>
                  <strong>{inboxHostName(tool)}</strong>
                  {computer && <span> on {computer}</span>}
                  <p>{text}</p>
                  {action === 'enable' && tried && error && <p role="alert">{error}</p>}
                </div>
                {command && <Command key={command} value={command} />}
                {action === 'agents' && <a href="#settings/agents">Agent settings</a>}
                {action === 'enable' && enable && (
                  <button
                    className="ib-uo-enable"
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true);
                      setTried(true);
                      try {
                        await enable();
                      } finally {
                        setSaving(false);
                      }
                    }}
                  >
                    {saving ? 'Turning on…' : 'Turn on'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
