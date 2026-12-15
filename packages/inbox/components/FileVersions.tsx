import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { plural, whenTime } from '../format';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@plannotator/ui/components/ui/dropdown-menu';
import { Icon } from '../icons';

export interface FileVersions {
  version: 'sent' | 'current';
  current: string;
  sent: string;
  onSelect: () => void;
}

export function fileVersions(
  file: InboxAttachmentState, version: FileVersions['version'], sender: string,
  records: readonly InboxAnnotationRecord[], earlier: readonly InboxAnnotationRecord[] | undefined,
  choose: (version: FileVersions['version']) => void,
): FileVersions | null {
  if (file.unavailable || (!file.changed_since_sent && version === 'current')) return null;
  const counts = { current: 0, sent: 0 };
  for (const comments of [records, earlier ?? []]) {
    for (const record of comments) {
      if (record.path !== file.path) continue;
      if (record.version === 'current') counts.current++;
      else if (record.version === file.sent_sha256) counts.sent++;
    }
  }
  const withCount = (label: string, n: number) => n ? `${label} · ${plural(n, 'comment')}` : label;
  const sent = file.captured === 'on_open'
    ? `First opened · ${whenTime(file.captured_at ?? file.sent_at)}`
    : `Sent by ${sender} · ${whenTime(file.sent_at)}`;
  return {
    version,
    current: withCount(file.current ? `Current file · edited ${whenTime(file.current.mtime)}` : 'Current file', counts.current),
    sent: withCount(sent, counts.sent),
    onSelect: () => choose(version === 'sent' ? 'current' : 'sent'),
  };
}

/** The same two copies, whether Versions stands alone or lives in More. */
export function VersionItems({ versions }: { versions: FileVersions }) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="text-[11px] text-muted-foreground">Versions</DropdownMenuLabel>
      {(['current', 'sent'] as const).map((key) => {
        const selected = versions.version === key;
        return (
          <DropdownMenuItem key={key} className="text-xs" aria-current={selected || undefined}
            data-full-view-version={selected ? undefined : key} onClick={selected ? undefined : versions.onSelect}>
            <Icon name={selected ? 'check' : 'clock'} size={15} className="ib-appi ib-glyph" />
            <span className="flex-1 [overflow-wrap:anywhere]">{versions[key]}</span>
          </DropdownMenuItem>
        );
      })}
    </DropdownMenuGroup>
  );
}

export function VersionsButton({ versions }: { versions: FileVersions }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<button type="button" className="ib-btn ib-ghost ib-sm" data-versions="" />}>
        <Icon name="clock" size={15} />Versions
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="max-w-[min(22rem,90vw)]"><VersionItems versions={versions} /></DropdownMenuContent>
    </DropdownMenu>
  );
}
