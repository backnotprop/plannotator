import { useEffect, useState } from 'react';
import type { InboxThreadPullsSummary, InboxThreadPullWire } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { pullStateWord } from '../threadPulls/model';

export function releaseWords(release: string | undefined, running: string | undefined) {
  if (!release) return 'Release unknown';
  if (release === 'next') return 'In the next release';
  const stable = /^v?\d+\.\d+\.\d+$/;
  if (!stable.test(release)) return 'Release unknown';
  if (!running || !stable.test(running)) return `Released in ${release}`;
  const current = running.replace(/^v/, '');
  const included = current.localeCompare(release.replace(/^v/, ''), 'en', { numeric: true }) >= 0;
  return `${release} · ${included ? 'Included in' : 'Missing from'} your v${current}`;
}

export function GoalRelease({ id, summary, active }: { id: string; summary: InboxThreadPullsSummary; active: boolean }) {
  const [pulls, setPulls] = useState<InboxThreadPullWire[]>([]);
  const [running, setRunning] = useState<string>();
  const revision = (summary.items ?? [summary.headline]).map(p => p.key + p.state).join(',');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    inboxApi.threadPulls(id, controller.signal, { releases: true }).then(async answer => {
      if (controller.signal.aborted) return;
      setPulls(answer.pulls);
      if (answer.pulls.some(p => p.release && p.release !== 'next')) {
        const health = await inboxApi.health();
        if (!controller.signal.aborted) setRunning(health.version);
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [active, id, revision]);
  return (summary.items ?? [summary.headline]).map(item => {
    const pull = pulls.find(p => p.pull === item.key);
    const state = pull?.state ?? item.state;
    return <div className="ib-goal-release" key={item.key}>
      {pull && <a href={pull.url} target="_blank" rel="noreferrer">{pull.label}</a>} {pullStateWord(state)}
      {state === 'merged' && <> · {releaseWords(pull?.release, running)}</>}
    </div>;
  });
}
