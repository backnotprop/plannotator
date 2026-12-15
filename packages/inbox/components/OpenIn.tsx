import { inboxUrl } from '../inboxUrl';
import { createContext, Fragment, useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode, type Ref } from 'react';
import { readInboxAttachmentKind, type InboxAttachmentState } from '@plannotator/core/inbox-types';
import { ContextMenu } from '@base-ui/react/context-menu';
import { AppIcon } from '@plannotator/ui/components/icons/AppIcon';
import { CodeSnippetPreview } from '@plannotator/ui/components/CodeSnippetPreview';
import { HostTitle, tooltipContainerOf } from '@plannotator/ui/components/HostTitle';
import { CodeSpanContext } from '@plannotator/ui/components/LocalLinkContext';
import { Tooltip } from '@plannotator/ui/components/Tooltip';
import { ArtifactPinMenuItem } from './ArtifactPinButton';
import { artifactPinnable } from '../artifactPins';
import { VersionItems, type FileVersions } from './FileVersions';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@plannotator/ui/components/ui/dropdown-menu';
import { useHoverPreview } from '@plannotator/ui/hooks/useHoverPreview';
import { useOpenInApps, useRememberedOpenInApp } from '@plannotator/ui/hooks/useOpenInApps';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { InboxApiError, inboxApi } from '../api';
import type { OpenInFileCode, OpenInFileScope } from '../openInWire';
import { Icon } from '../icons';
import { newTabMenu, newTabUrl, onAnotherMachine, openInMenu, openInMenuFor, remembersOpenInItem, type OpenInItem, type OpenInMenu } from '../openIn';
import { readableVersion } from '../attachments';
import { onLinkedMachine, readsServedFor, useLinkedReadsRev } from '../linkedReads';
import { projectFileOfLink } from '../links';
import { useInboxFileSource } from '../fileSource';
import { usePhone, useTouchScreen } from '../phone';
import { Tip } from './Tip';
import { useContextMenuTrigger } from './useContextMenuTrigger';
import { copyImageToClipboard } from '../copyImage';
import { useMessageArm } from '../messageArming';
import { ReuseMenuItem, useReuse } from '../reuse';

/**
 * "Open in" for an attachment (design record "inbox-open-in", approved
 * 2026-10-14; the look is mock-v2): a compact split button in the pane's
 * header (the app's icon and "Open", and a caret for the list), a ⋯ menu on
 * each tile with the same list, and over the tailnet or on a phone a single
 * "Open in new tab" icon for HTML and images. No keyboard shortcut.
 *
 * Where the window is: `apps` on this computer, `tab` through the tailnet
 * or on a phone (launching an app is loopback-only on the server too).
 */
export type OpenInSurface = 'apps' | 'tab';

/** The Inbox's own, local-only app list (GET; 403 through the tailnet). */
export const INBOX_OPEN_IN_APPS_URL = inboxUrl('/open-in/apps');

const ERROR_MS = 4000;

/** Picking from a menu: the launch, what it says while it runs, and Copy path. */
function useOpenInActions(path: string | null, open: (id: string) => Promise<{ ok: boolean; error?: string }>, remember: (id: string) => void) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const flash = (text: string, error: boolean) => {
    setStatus({ text, error });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus(null), ERROR_MS);
  };

  const launch = async (item: OpenInItem) => {
    if (item.kind === 'browser' || busy) return;
    if (remembersOpenInItem(item)) remember(item.id);
    setBusy(true);
    setStatus(null);
    try {
      const result = await open(item.id);
      if (!result.ok) flash(result.error || `Could not open ${item.label}`, true);
    } catch (cause) {
      flash(cause instanceof InboxApiError ? cause.message : `Could not open ${item.label}`, true);
    } finally {
      setBusy(false);
    }
  };

  const copyPath = async () => {
    const ok = path !== null && (await copyTextToClipboard(path));
    flash(ok ? 'Path copied' : 'Could not copy the path', !ok);
  };

  return { busy, status, launch, copyPath, flash };
}

/**
 * Everything an attachment's control needs: the menu, and picking from it. `enabled: false`: no list is read, no
 * menu. A file on another machine, or a window over the tailnet (`tab`), is `here: false`: no list is read either, and
 * the menu is what works with no app (`newTabMenu`: a new tab, Copy path).
 */
function useOpenIn(attachment: InboxAttachmentState, version: 'current' | 'sent', enabled = true, tab = false) {
  const here = !tab && !onAnotherMachine(attachment);
  // A read that did not answer (a restarting Inbox) is asked again for the next file.
  const answer = useOpenInApps(INBOX_OPEN_IN_APPS_URL, enabled && here, attachment.id);
  const [remembered, remember] = useRememberedOpenInApp();
  const menu: OpenInMenu | null = !enabled
    ? null
    : !here
      ? newTabMenu(attachment, version)
      : answer?.available
        ? openInMenu(attachment, answer.apps, answer.platform ?? 'linux', remembered, version)
        : null;
  const actions = useOpenInActions(attachment.path, (id) => inboxApi.openIn(attachment.id, id), remember);
  return { here, answer, menu, ...actions };
}

function ItemIcon({ item, kind }: { item: OpenInItem; kind: unknown }) {
  if (item.kind === 'browser') return <Icon name="globe" size={15} className="ib-appi ib-glyph" />;
  if (item.kind === 'default') return <Icon name={readInboxAttachmentKind(kind) === 'image' ? 'photo' : 'doc'} size={15} className="ib-appi ib-glyph" />;
  return <AppIcon id={item.icon} className="ib-appi" />;
}

function missingLabel(attachment: InboxAttachmentState): string {
  return attachment.unavailable?.code === 'attachment_missing' ? 'Missing' : 'Changed';
}

/** The list both menus show: the apps, then Copy path. */
function OpenInMenuItems({ kind, missingWord, menu, onLaunch, onCopyPath }: { kind: unknown; missingWord: string; menu: OpenInMenu; onLaunch: (item: OpenInItem) => void; onCopyPath: () => void }) {
  return (
    <>
      {menu.items.map((item) =>
        item.kind === 'browser' ? (
          <DropdownMenuItem
            key={item.id}
            className="text-xs"
            render={<a href={item.href} target="_blank" rel="noopener noreferrer" />}
            data-open-in-item={item.id}
          >
            <ItemIcon item={item} kind={kind} />
            <span className="flex-1 truncate">{item.label}</span>
            {item === menu.primary && <Icon name="check" size={14} className="ib-openin-check" />}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            key={item.id}
            className="text-xs"
            disabled={menu.missing}
            onClick={() => onLaunch(item)}
            data-open-in-item={item.id}
          >
            <ItemIcon item={item} kind={kind} />
            <span className="flex-1 truncate">{item.label}</span>
            {/* The file is gone or changed type: the apps are disabled and say so. */}
            {menu.missing && <span className="ib-openin-miss">{missingWord}</span>}
            {item === menu.primary && <Icon name="check" size={14} className="ib-openin-check" />}
          </DropdownMenuItem>
        ),
      )}
      {menu.items.length > 0 && <DropdownMenuSeparator />}
      <DropdownMenuItem className="text-xs" onClick={onCopyPath} data-open-in-item="copy-path">
        <Icon name="copy" size={15} className="ib-appi ib-glyph" />
        <span className="flex-1">Copy path</span>
      </DropdownMenuItem>
    </>
  );
}

function Status({ status }: { status: { text: string; error: boolean } | null }) {
  return (
    <span className={`ib-openin-status${status?.error ? ' ib-err' : ' ib-sr'}`} role="status" aria-live="polite" data-open-in-status="">
      {status?.text ?? ''}
    </span>
  );
}

/**
 * The pane header's control. On this computer: the split button (or, while
 * the apps are unknown to this server, the new-tab icon). Over the tailnet:
 * what a file on another machine shows, a new tab for HTML and images and
 * Copy path (no server call: the path is the record's). On a phone: the
 * new-tab icon (its Copy path is in full screen's ⋯ and the tile's menu).
 */
export function OpenInControl({
  attachment,
  version,
  surface,
  label,
  big = false,
}: {
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  surface: OpenInSurface;
  /** Show "Open" beside the icon (a pane wide enough for it). */
  label: boolean;
  /** A phone's 44 px icon. */
  big?: boolean;
}) {
  if (surface === 'tab' && big) return <NewTabButton attachment={attachment} version={version} big={big} />;
  return <OpenInSplit attachment={attachment} version={version} label={label} tab={surface === 'tab'} />;
}

function NewTabButton({ attachment, version, big }: { attachment: InboxAttachmentState; version: 'current' | 'sent'; big: boolean }) {
  const href = newTabUrl(attachment, version);
  if (!href) return null;
  return (
    <Tip content="Open in new tab">
      <a className="ib-iconbtn" href={href} target="_blank" rel="noopener noreferrer" aria-label="Open in new tab" data-open-in-tab="">
        <Icon name="external" size={big ? 18 : 16} />
      </a>
    </Tip>
  );
}

function OpenInSplit({ attachment, version, label, tab }: { attachment: InboxAttachmentState; version: 'current' | 'sent'; label: boolean; tab: boolean }) {
  const { here, answer, menu, busy, status, launch, copyPath } = useOpenIn(attachment, version, true, tab);
  // A file on another machine (or over the tailnet) with nothing but Copy path: a plain button, not a one-item list.
  if (!here && menu && menu.items.length === 0) return <CopyPathButton id={attachment.id} status={status} copyPath={copyPath} />;
  if (!here && menu) return <SplitButton id={attachment.id} kind={attachment.kind} missingWord="" menu={menu} label={label} busy={busy} status={status} launch={launch} copyPath={copyPath} />;
  if (!answer) return null;
  // A server without the local app list (an older Inbox): a new tab is all there is.
  if (!menu) return <NewTabButton attachment={attachment} version={version} big={false} />;
  return <SplitButton id={attachment.id} kind={attachment.kind} missingWord={missingLabel(attachment)} menu={menu} label={label} busy={busy} status={status} launch={launch} copyPath={copyPath} />;
}

/** Copy path alone (a file on another machine that has no new tab): one action, one button. */
function CopyPathButton({ id, status, copyPath }: { id: string; status: { text: string; error: boolean } | null; copyPath: () => Promise<void> }) {
  return (
    <span className="ib-openin" data-open-in={id}>
      <Tip content="Copy path">
        <button type="button" className="ib-iconbtn" onClick={() => void copyPath()} aria-label="Copy path" data-open-in-copy-path="">
          <Icon name="copy" size={16} />
        </button>
      </Tip>
      <Status status={status} />
    </span>
  );
}

/** The split button: the app's icon (and "Open"), and a caret for the list. */
function SplitButton({
  id,
  kind,
  missingWord,
  menu,
  label,
  busy,
  status,
  launch,
  copyPath,
  onOpenChange,
  note,
}: {
  id: string;
  kind: unknown;
  missingWord: string;
  menu: OpenInMenu;
  label: boolean;
  busy: boolean;
  status: { text: string; error: boolean } | null;
  launch: (item: OpenInItem) => Promise<void>;
  copyPath: () => Promise<void>;
  onOpenChange?: (open: boolean) => void;
  /** Added to the button's hover words. */
  note?: string;
}) {
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const primary = menu.primary;
  const disabled = !primary || busy || (menu.missing && primary.kind !== 'browser');
  const title = !primary ? 'Open in…' : menu.missing && primary.kind !== 'browser' ? missingWord : primary.label;
  const face = (
    <>
      {primary && <ItemIcon item={primary} kind={kind} />}
      {label && <span>Open</span>}
    </>
  );
  return (
    <span className="ib-openin" data-open-in={id}>
      <span className={`ib-split${open ? ' ib-on' : ''}${menu.missing ? ' ib-dis' : ''}`}>
        {primary?.kind === 'browser' ? (
          <Tip content={title}>
            <a className="ib-sa" href={primary.href} target="_blank" rel="noopener noreferrer" aria-label="Open in Browser" data-open-in-primary="browser">
              {face}
            </a>
          </Tip>
        ) : (
          <Tip content={note ? `${title}: ${note}` : title}>
            <button
              type="button"
              className="ib-sa"
              disabled={disabled}
              onClick={() => primary && void launch(primary)}
              aria-label={primary ? `Open in ${primary.label}` : 'Open'}
              data-open-in-primary={primary?.id ?? ''}
            >
              {face}
            </button>
          </Tip>
        )}
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <Tip content="Open in…">
            <DropdownMenuTrigger render={<button type="button" className="ib-st" aria-label="Open in…" data-open-in-caret="" />}>
              <Icon name="chevD" size={12} />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" sideOffset={6} className="min-w-[12rem]" finalFocus={false} data-open-in-menu={id}>
            <OpenInMenuItems kind={kind} missingWord={missingWord} menu={menu} onLaunch={(item) => void launch(item)} onCopyPath={() => void copyPath()} />
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
      <Status status={status} />
    </span>
  );
}

/** The last answer for each referenced file: a header drawn again (a diff scrolled back) shows its control at once while it asks again. */
const knownFiles = new Map<string, { path: string; kind: string } | null>();

/**
 * "Open in" for a file something references, by its project-relative path (a message's code spans, a review's
 * diff headers). The split button, without "Open". Through the tailnet (the apps route refuses it), and for a file on
 * the thread's linked machine (asked there, its path there), Copy path alone; nothing at all when the file is not on
 * the thread's computer, or on a phone, as there is no app to launch. `line` goes along
 * when the app's launcher takes one. `label`: the word "Open" on the button (the code window's header). `note`: added to the button's hover words.
 */
export function OpenInFile({ scope, path, line, label = false, onListOpenChange, note }: { scope: OpenInFileScope; path: string; line?: number; label?: boolean; onListOpenChange?: (open: boolean) => void; note?: string }) {
  const phone = usePhone();
  const { writes } = useInboxFileSource();
  if (phone || !writes) return null;
  return <OpenInFileSplit scope={scope} path={path} line={line} label={label} onListOpenChange={onListOpenChange} note={note} />;
}

/** Whether a referenced file is here and what kind, remembered for the next control drawn for it. */
async function checkOpenInFile(scope: OpenInFileScope, path: string): Promise<{ path: string; kind: string } | null> {
  const key = JSON.stringify([scope, path]);
  try {
    const found = await inboxApi.openInFileCheck(scope, path);
    const next = found.found && found.path && found.kind ? { path: found.path, kind: found.kind } : null;
    // Not asked there yet (that machine has not said it serves these reads): nothing known, so nothing kept.
    if ('thread' in scope && !readsServedFor(scope.thread)) knownFiles.delete(key);
    else knownFiles.set(key, next);
    return next;
  } catch {
    knownFiles.delete(key);
    return null;
  }
}

function OpenInFileSplit({ scope, path, line, label, onListOpenChange, note }: { scope: OpenInFileScope; path: string; line?: number; label: boolean; onListOpenChange?: (open: boolean) => void; note?: string }) {
  const answer = useOpenInApps(INBOX_OPEN_IN_APPS_URL, true, path);
  const [remembered, remember] = useRememberedOpenInApp();
  const key = JSON.stringify([scope, path]);
  const [file, setFile] = useState(() => knownFiles.get(key) ?? null);
  const available = answer?.available === true;
  // Asked once the app list answered either way: without apps (over the tailnet) a file that is here still has its path.
  const answered = answer !== null;
  // A linked machine's file is asked again when that machine's facts change: its marks came, or it is back online.
  // This computer's own files are not asked again for another machine's comings and goings.
  const linkedRev = useLinkedReadsRev();
  const farRev = 'thread' in scope && onLinkedMachine(scope.thread) ? linkedRev : 0;
  useEffect(() => {
    setFile(knownFiles.get(key) ?? null);
    if (!answered) return;
    let live = true;
    void checkOpenInFile(scope, path).then((next) => {
      if (live) setFile(next);
    });
    return () => {
      live = false;
    };
    // `key` names the scope and the path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, answered, farRev]);
  const { busy, status, launch, copyPath } = useOpenInActions(file?.path ?? null, (id) => inboxApi.openInFile(scope, path, id, line), remember);
  if (!file) return null;
  // No app to launch here (a window over the tailnet), or the file is on the thread's linked machine (its path there;
  // an app here cannot open a file that is not on this disk): Copy path alone, as for an attachment there.
  if (!available || ('thread' in scope && onLinkedMachine(scope.thread))) return <CopyPathButton id={path} status={status} copyPath={copyPath} />;
  const menu = openInMenuFor(file, answer.apps, answer.platform ?? 'linux', remembered, null, false);
  return <SplitButton id={path} kind={file.kind} missingWord="" menu={menu} label={label} busy={busy} status={status} launch={launch} copyPath={copyPath} onOpenChange={onListOpenChange} note={note} />;
}

/**
 * A code span that names a file (`src/retry.ts:12`) in a message: it looks as it does without this, and resting on it
 * shows the code (`OpenInCodeHover`).
 */
export function OpenInCodeSpan({ scope, text, children }: { scope: OpenInFileScope; text: string; children: ReactNode }) {
  const named = projectFileOfLink(text);
  if (!named) return <>{children}</>;
  return <OpenInCodeHover scope={scope} path={named.path} line={named.line} lineEnd={named.lineEnd}>{children}</OpenInCodeHover>;
}

/**
 * Code spans in what `children` draws (a message, a board, and a guide through its reader): each that names a file
 * shows its code. `on` is Code review.
 */
export function OpenInCodeSpans({ scope, on, children }: { scope: OpenInFileScope; on: boolean; children: ReactNode }) {
  const key = JSON.stringify(scope);
  const render = useMemo(
    () => (on ? (text: string, code: ReactNode) => <OpenInCodeSpan scope={scope} text={text}>{code}</OpenInCodeSpan> : null),
    // `key` names the scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, on],
  );
  return <CodeSpanContext.Provider value={render}>{children}</CodeSpanContext.Provider>;
}

/** A file named with no line shows this much of its top. */
const FILE_TOP_LINES = 40;
/** Lines kept around a named line or range. */
const CONTEXT_LINES = 6;

/**
 * Words that name a file, in a line of text: they stay as they are, and hovering them shows the code in ui's code
 * window (the one plan review's and annotate's code links use), with Open and its editor list in the window's header.
 * Nothing is asked until the pointer rests. A name that is no file here or in the PR shows nothing, then `title` if given.
 *
 * With no hover (a touch screen), a tap shows the same window as a sheet from the bottom edge. A phone has no editor
 * to open, so its sheet has the code, and the forge's link for a PR's file. By keyboard, focus shows the window, Tab or
 * Enter goes into it and Escape closes it.
 */
export function OpenInCodeHover({ scope, path, line, lineEnd, title, children }: { scope: OpenInFileScope; path: string; line?: number; lineEnd?: number; title?: string; children: ReactNode }) {
  const { writes } = useInboxFileSource();
  if (!writes) return <>{title ? <HostTitle title={title}>{children as ReactElement}</HostTitle> : children}</>;
  return <CodeHoverWindow scope={scope} path={path} line={line} lineEnd={lineEnd} title={title}>{children}</CodeHoverWindow>;
}

interface CodeHoverWords {
  scope: OpenInFileScope;
  path: string;
  line?: number;
  lineEnd?: number;
}

/** What words that name a file do, wherever they are drawn: the file's read, the window, and how it stays and closes. */
function useCodeHover({ scope, path, line, lineEnd }: CodeHoverWords, raised = false) {
  const phone = usePhone();
  const touch = useTouchScreen();
  const [missing, setMissing] = useState(false);
  const [told, setTold] = useState(false);
  // The read out now: a new rest, or the words gone, stops it (a sleeping machine's read never lingers).
  const reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);
  const hover = useHoverPreview<Extract<OpenInFileCode, { found: true }>>(async () => {
    reading.current?.abort();
    const read = (reading.current = new AbortController());
    // Open's own answer comes with the code, so the window opens whole.
    const [answer] = await Promise.all([inboxApi.openInFileCode(scope, path, read.signal).catch(() => null), phone ? null : checkOpenInFile(scope, path)]);
    setMissing(!answer?.found);
    // Still resting on the words: they say so now, with no second rest.
    if (!answer?.found && (pointerIn.current || document.activeElement === hover.anchorRef.current)) setTold(true);
    return answer?.found ? answer : null;
  });
  const { preview, anchorRef, dismiss: close } = hover;
  const windowEl = useRef<HTMLDivElement | null>(null);
  // The editor list portals away from the window: while it is open, leaving the window closes nothing.
  const listOpen = useRef(false);
  const pointerIn = useRef(false);
  const dismiss = useCallback(() => {
    if (!listOpen.current) close();
  }, [close]);
  const enter = (event?: { buttons: number }) => {
    pointerIn.current = true;
    // Not during a drag: the person is selecting words.
    if (!event?.buttons) hover.onEnter();
  };
  const leave = () => {
    pointerIn.current = false;
    setTold(false);
    if (!listOpen.current) hover.onLeave();
  };
  const controls = () => Array.from(windowEl.current?.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)') ?? []);

  // While open, Escape closes it, focus back on the words when it was inside. Used: the window's own Escape skips it.
  const open = !!preview;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || listOpen.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (windowEl.current?.contains(document.activeElement)) anchorRef.current?.focus();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open, close, anchorRef]);

  const element = (
    // Always drawn: a comment's marks move the text beside the words, so nothing may be inserted among them later.
    // A portal's events still reach the page's own handlers through React: not a click in here.
    <span
      style={{ display: 'contents' }}
      onClick={(event) => event.stopPropagation()}
      onBlur={(event) => {
        const to = event.relatedTarget;
        if (touch || pointerIn.current || (to instanceof Node && (windowEl.current?.contains(to) || anchorRef.current?.contains(to)))) return;
        leave();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const list = controls();
        const atEdge = document.activeElement === (event.shiftKey ? list[0] : list.at(-1));
        if (!atEdge) return;
        // Back to the words: from there, Tab goes on through the page.
        if (event.shiftKey) event.preventDefault();
        anchorRef.current?.focus();
      }}
    >
      {preview && (
        <CodeHoverPreview
          anchorEl={anchorRef.current}
          contents={preview.contents}
          path={path}
          line={line}
          lineEnd={lineEnd}
          pull={preview.pull}
          sheet={touch}
          windowRef={(el) => {
          windowEl.current = el;
          if (el && raised) el.dataset.codeHoverRaised = '';
        }}
          onDismiss={dismiss}
          onMouseEnter={() => {
            pointerIn.current = true;
            hover.previewHandlers.onMouseEnter();
          }}
          onMouseLeave={leave}
          actions={
            <>
              {preview.pull && (
                <a className="ib-code-hover-forge" href={withLines(preview.pull, line, lineEnd)} target="_blank" rel="noopener noreferrer" data-code-hover-forge="">
                  Open on {preview.pull.platform === 'gitlab' ? 'GitLab' : 'GitHub'}
                </a>
              )}
              <OpenInFile
                scope={scope}
                path={path}
                line={line}
                label
                note={preview.pull ? "opens this computer's copy" : undefined}
                onListOpenChange={(next) => {
                  listOpen.current = next;
                  // Closed with the pointer gone: the window goes too.
                  if (!next && !pointerIn.current && !touch) hover.onLeave();
                }}
              />
              {touch && (
                <button type="button" className="ib-code-hover-close" onClick={() => hover.dismiss()} data-code-hover-close="">
                  Close
                </button>
              )}
            </>
          }
        />
      )}
    </span>
  );
  return { hover, touch, open, missing, told, enter, leave, controls, windowEl, pointerIn, element };
}

function CodeHoverWindow({ title, children, ...words }: CodeHoverWords & { title?: string; children: ReactNode }) {
  const { hover, touch, open, missing, told, enter, leave, controls, windowEl, pointerIn, element } = useCodeHover(words);
  const anchor = (
    <span
      ref={(el) => {
        hover.anchorRef.current = el;
      }}
      className="ib-code-hover"
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-description={title && missing ? title : undefined}
      data-code-hover={words.path}
      onMouseEnter={touch ? undefined : enter}
      onMouseLeave={touch ? undefined : leave}
      onFocus={(event) => {
        if (!touch && event.target.matches(':focus-visible')) hover.onEnter();
      }}
      onBlur={(event) => {
        if (touch || (event.relatedTarget instanceof Node && windowEl.current?.contains(event.relatedTarget))) return;
        if (!pointerIn.current) leave();
      }}
      onClick={(event) => {
        if (!touch) return;
        event.stopPropagation();
        if (window.getSelection()?.isCollapsed !== false) hover.onEnter();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (open) controls()[0]?.focus();
          else hover.onEnter();
        } else if (event.key === 'Tab' && !event.shiftKey && open) {
          const first = controls()[0];
          if (first) {
            event.preventDefault();
            first.focus();
          }
        }
      }}
    >
      {children}
    </span>
  );

  return (
    <>
      {/* Always this tooltip, closed until the file is known to be missing: redrawing the words would lose a comment's highlight on them. */}
      {title ? (
        <Tooltip
          content={title}
          wide
          escapePassesThrough
          forceOpen={told}
          shouldOpen={() => missing && !touch}
          container={hover.anchorRef.current ? tooltipContainerOf(hover.anchorRef.current) : null}
        >
          {anchor}
        </Tooltip>
      ) : (
        anchor
      )}
      {element}
    </>
  );
}

/**
 * The same window for code spans a host draws as HTML, which has no spans to wrap (Ask AI's answers, `ChatMarkdown`):
 * handlers for the host's own element, so nothing is added around what it draws, and the window to draw beside it. One
 * window at a time. `on` is Code review: off, there are no handlers and no window.
 */
export function useOpenInCodeRegion(scope: OpenInFileScope, on: boolean): { handlers?: Pick<HTMLAttributes<HTMLElement>, 'onMouseOver' | 'onClick'>; window: ReactNode } {
  const touch = useTouchScreen();
  const { writes } = useInboxFileSource();
  const [at, setAt] = useState<{ el: HTMLElement; turn: number; path: string; line?: number; lineEnd?: number } | null>(null);
  const turns = useRef(0);
  if (!on || !writes) return { window: null };
  /** The file a code span or a link with no scheme names. */
  const namedBy = (target: EventTarget) => {
    const el = target instanceof Element ? target.closest<HTMLElement>('code, a') : null;
    if (!el || el.closest('pre, [data-code-snippet-preview]')) return null;
    const words = el.tagName === 'A' ? el.getAttribute('href') ?? '' : el.textContent ?? '';
    if (el.tagName === 'A' && /^[a-z][a-z0-9+.-]*:|^\/\//i.test(words)) return null;
    const named = projectFileOfLink(words);
    return named && { el, ...named };
  };
  const show = (event: ReactMouseEvent<HTMLElement>) => {
    // Not during a drag: the person is selecting words.
    if (event.buttons) return;
    const named = namedBy(event.target);
    if (!named) return;
    // A tap on a link stays here: its address means nothing to a browser.
    if (touch && named.el.tagName === 'A') event.preventDefault();
    if (named.el === at?.el) return;
    if (touch && window.getSelection()?.isCollapsed === false) return;
    setAt({ ...named, turn: (turns.current += 1) });
  };
  return {
    handlers: {
      onMouseOver: touch ? undefined : show,
      onClick: (event) => {
        if (touch) show(event);
        else if (namedBy(event.target)?.el.tagName === 'A') event.preventDefault();
      },
    },
    window: at && <CodeRegionWindow key={at.turn} scope={scope} anchor={at.el} path={at.path} line={at.line} lineEnd={at.lineEnd} />,
  };
}

function CodeRegionWindow({ anchor, ...words }: CodeHoverWords & { anchor: HTMLElement }) {
  // Over a floating window (Ask AI's), so drawn above it.
  const { hover, touch, enter, leave, windowEl, element } = useCodeHover(words, true);
  useEffect(() => {
    hover.anchorRef.current = anchor;
    const open = touch ? () => hover.onEnter() : enter;
    // It came on the pointer's arrival or the tap, which started this.
    open();
    const type = touch ? 'click' : 'mouseenter';
    // Straight from the span into its window (a quick move skips the gap): the browser's mouseleave comes after
    // React's enter on the window, so leaving here would close the window under the pointer.
    const away = (event: MouseEvent) => {
      if (event.relatedTarget instanceof Node && windowEl.current?.contains(event.relatedTarget)) return;
      leave();
    };
    anchor.addEventListener(type, open);
    if (!touch) anchor.addEventListener('mouseleave', away);
    return () => {
      anchor.removeEventListener(type, open);
      anchor.removeEventListener('mouseleave', away);
    };
    // One span for this window's life (`key` in OpenInCodeRegion); its handlers read only refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);
  return <>{element}</>;
}

/** A file's address on its forge, at the lines the words name. */
function withLines(pull: { platform: 'github' | 'gitlab'; url: string }, line?: number, lineEnd?: number): string {
  if (!line) return pull.url;
  if (!lineEnd || lineEnd === line) return `${pull.url}#L${line}`;
  return `${pull.url}#L${line}-${pull.platform === 'gitlab' ? '' : 'L'}${lineEnd}`;
}

/** The lines the code window shows for the words: around what they name, or the file's top when they name no line (or one past its end). */
function CodeHoverPreview({ contents, path, line, lineEnd, pull, ...window }: {
  contents: string;
  path: string;
  line?: number;
  lineEnd?: number;
  pull?: { label: string };
  anchorEl: HTMLElement | null;
  sheet: boolean;
  windowRef: Ref<HTMLDivElement>;
  onDismiss: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  actions: ReactNode;
}) {
  // A file's last newline ends its last line: no empty row after it.
  const text = useMemo(() => contents.replace(/\r?\n$/, ''), [contents]);
  const count = useMemo(() => text.split('\n').length, [text]);
  const named = line && line <= count ? line : null;
  return (
    <CodeSnippetPreview
      {...window}
      container={window.anchorEl ? tooltipContainerOf(window.anchorEl) : null}
      contents={text}
      filepath={path}
      title={pull ? `${path} · ${pull.label}` : path}
      line={named ?? 1}
      lineEnd={named ? (lineEnd && lineEnd > named ? Math.min(lineEnd, count) : undefined) : Math.min(FILE_TOP_LINES, count)}
      contextLines={named ? CONTEXT_LINES : 0}
    />
  );
}

/**
 * The list a tile's ⋯ and its right-click menu show: Open side by side / full screen, Download, Pin, then the apps
 * and Copy path. A message's file tile (`fileTile`) leads with Add to your reply and Download, then the rest in that order.
 */
function TileMenuItems({
  attachment,
  version,
  fileTile,
  reusable,
  onOpenAs,
  download,
  pin,
  onCopyImage,
  menu,
  onLaunch,
  onCopyPath,
}: {
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  /** A message's file tile: Add to your reply first, Download after it, then the rest. */
  fileTile: boolean;
  /** Add to your reply (reuse.tsx: the tile button's action and words); false with no provider, as no button. */
  reusable: boolean;
  onOpenAs?: (view: 'full' | 'side') => void;
  download: string | null;
  /** Pin / Unpin beside Download (the viewer's, ArtifactPinMenuItem); null: no pin. */
  pin: { threadId: string; key: string } | null;
  /** An image: Copy image, what the browser's own Copy Image leaves (copyImage.ts). */
  onCopyImage: (() => void) | null;
  menu: OpenInMenu | null;
  onLaunch: (item: OpenInItem) => void;
  onCopyPath: () => void;
}) {
  const openAs = onOpenAs && (
    <>
      {/* This file in that view; the remembered choice is unchanged (fileView.ts). */}
      <DropdownMenuItem className="text-xs" onClick={() => onOpenAs('side')} data-open-as="side">
        <Icon name="sideBySide" size={15} className="ib-appi ib-glyph" />
        <span className="flex-1">Open side by side</span>
      </DropdownMenuItem>
      <DropdownMenuItem className="text-xs" onClick={() => onOpenAs('full')} data-open-as="full">
        <Icon name="frame" size={15} className="ib-appi ib-glyph" />
        <span className="flex-1">Open full screen</span>
      </DropdownMenuItem>
    </>
  );
  const save = download && (
    // The version the tile opens, under the file's own name: an HTML page or a Markdown file is saved, never opened.
    <DropdownMenuItem className="text-xs" render={<a href={download} download={attachment.name} />} data-tile-download={attachment.id}>
      <Icon name="download" size={15} className="ib-appi ib-glyph" />
      <span className="flex-1">{version === 'sent' ? 'Download the sent version' : 'Download'}</span>
    </DropdownMenuItem>
  );
  const keep = (pin || onCopyImage) && (
    <>
      {pin && <ArtifactPinMenuItem threadId={pin.threadId} artifactKey={pin.key} name={attachment.name} separator={false} />}
      {onCopyImage && (
        <DropdownMenuItem className="text-xs" onClick={onCopyImage} data-tile-copy-image={attachment.id}>
          <Icon name="copy" size={15} className="ib-appi ib-glyph" />
          <span className="flex-1">Copy image</span>
        </DropdownMenuItem>
      )}
    </>
  );
  const apps = menu && <OpenInMenuItems kind={attachment.kind} missingWord={missingLabel(attachment)} menu={menu} onLaunch={onLaunch} onCopyPath={onCopyPath} />;
  const lead = (reusable || save) && (
    <>
      {reusable && <ReuseMenuItem file={attachment} version={version} />}
      {save}
    </>
  );
  // With no Open as between them, Download keeps Pin and Copy image beside it, as today.
  const groups = (fileTile ? (openAs ? [lead, openAs, keep, apps] : [(lead || keep) && <>{lead}{keep}</>, apps]) : [openAs, (save || keep) && <>{save}{keep}</>, apps]).filter(Boolean);
  return (
    <>
      {groups.map((group, index) => (
        <Fragment key={index}>
          {index > 0 && <DropdownMenuSeparator />}
          {group}
        </Fragment>
      ))}
    </>
  );
}

/** The ⋯ menu's look (ui's DropdownMenuContent), for the right-click one: Base UI's context menu has its own positioner, at the pointer. */
const TILE_CONTEXT_POPUP =
  'z-50 min-w-[12rem] overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md origin-[var(--transform-origin)] transition-[opacity,scale] duration-150 ease-out data-[starting-style]:opacity-0 data-[starting-style]:scale-95 data-[ending-style]:opacity-0 data-[ending-style]:scale-95';
/** The tile's own control inside what `render` draws: a tile's button or download link, an Artifacts card, a gallery picture. */
const TILE_CONTROL = '[data-attachment-id], [data-artifact-tile], [data-gallery-image]';
const NO_SLOT = { order: [], fallback: () => null };

type GridMenu = { target: string | null; popup: ReturnType<typeof useContextMenuTrigger>['popup'] };
export const GridMenuContext = createContext<GridMenu | null>(null);

/** One right-click target for the grid. Keep the last target through closing for final focus. */
export function MiniMenus({ children, enabled }: { children: ReactElement; enabled: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<string | null>(null);
  const button = (id: string) => root.current?.querySelector<HTMLElement>(`[data-grid-file="${CSS.escape(id)}"][data-artifact-tile]`) ?? null;
  const context = useContextMenuTrigger({
    itemOf: node => node instanceof Element && root.current?.contains(node) ? node.closest<HTMLElement>('[data-grid-file]') : null,
    idOf: node => node.dataset.gridFile!,
    buttonFor: button,
    has: id => !!button(id),
    slotOf: () => NO_SLOT,
    stateOf: () => '',
    disabled: !enabled,
    onTarget: id => { if (id) setTarget(id); },
  });
  // The grid uses its existing keys. Only the platform's contextmenu opens this menu.
  const { onKeyDown: _key, ...trigger } = context.trigger;
  return (
    <GridMenuContext.Provider value={{ target, popup: context.popup }}>
      <ContextMenu.Root {...context.root}>
        <ContextMenu.Trigger ref={root} render={children} {...trigger} />
      </ContextMenu.Root>
    </GridMenuContext.Provider>
  );
}

/**
 * A file's menu on a tile and on an Artifacts card (the owner, 2026-11-08: "a
 * simpler, faster way to download attachments ... the context menu should
 * also have Download"). On this computer a ⋯ sits beside the tile (a sibling
 * of its button, never inside it); on an Artifacts card it shows on hover,
 * keyboard focus or open, always on a touch screen, and on a message's file
 * tile always (below). A right-click anywhere on the tile opens the same
 * list at the pointer, here and through the tailnet alike: Open side by side /
 * Open full screen, Download (the version the tile opens, as the file's own
 * name), Pin / Unpin (a thread of this machine, as the viewer's pin), then the
 * apps and Copy path on this computer. The trigger's rules are
 * `useContextMenuTrigger`'s (rows, cards): a touch never opens it (no long
 * press), and with nothing to list (the tour writes nothing) the browser's
 * own menu shows. No key of its own: the hook's Shift+F10 is left off.
 *
 * An image also gets Copy image: what the browser's own Copy Image leaves, so a
 * paste into a reply is still the same file (reusePaste.ts).
 *
 * A message's file tile (`fileTile`; the owner, 2026-11-29: "file attachments
 * need the three ellipses popover menu where one option is an add as an
 * attachment, the other is download") has its ⋯ everywhere, always shown: on
 * this computer, through the tailnet and on a phone. Its list leads with Add
 * to your reply (where the tile's own button was) and Download.
 *
 * `render` draws the tile (or its wrapper) with `more`, the ⋯ (null off this
 * computer, but on a file tile), and `status`, the line that says why a launch
 * or a copy failed, placed inside it where it has a wrapper.
 */
export function TileMenu({
  attachment,
  surface,
  fileTile = false,
  deferMenu = false,
  grid,
  onOpenAs,
  pin: pinOf,
  render,
}: {
  attachment: InboxAttachmentState;
  surface?: OpenInSurface;
  /** A message's file tile (AttachmentTiles): the ⋯ on every surface, Add to your reply and Download first. */
  fileTile?: boolean;
  /** A grid may display dozens of these at once. Keep the plain trigger until first use. */
  deferMenu?: boolean;
  /** Mini uses a single context trigger for all the visible files. */
  grid?: { popup: GridMenu['popup'] | null };
  onOpenAs?: (view: 'full' | 'side') => void;
  /** The file's pin (its thread and artifact key); absent (the tour): none. */
  pin?: { threadId: string; key: string };
  render: (more: ReactNode, status: ReactNode) => ReactElement;
}) {
  const version = readableVersion(attachment);
  const source = useInboxFileSource();
  const apps = surface === 'apps';
  const reuse = useReuse();
  const reusable = fileTile && reuse !== null;
  // The ⋯: on this computer, and on a message's file tile everywhere.
  const dots = apps || fileTile;
  // Over the tailnet or on a phone the tile's menu has a new tab and Copy path (a ⋯ only on a message's file tile).
  const { menu, status, launch, copyPath, flash } = useOpenIn(attachment, version, apps || (surface === 'tab' && source.writes), surface === 'tab');
  const arm = useMessageArm();
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false);
  // A source that writes nothing (the tour): no Download, as the viewer's.
  const download = source.writes ? source.downloadUrl(attachment, version) : null;
  // Nothing leaves the window in the tour: no Copy image either.
  const copyImage =
    source.writes && readInboxAttachmentKind(attachment.kind) === 'image'
      ? () => void copyImageToClipboard(source.imageUrl(attachment, version), attachment.name).then((ok) => flash(ok ? 'Image copied' : 'Could not copy the image', !ok))
      : null;
  const pin = pinOf && artifactPinnable(pinOf.threadId) ? pinOf : null;
  const empty = !reusable && !onOpenAs && !download && !pin && !menu;
  // Closed by a key (an item, Escape), the ⋯'s menu puts focus back on the ⋯, as the tile's own button kept it. Not
  // after a pointer (no ring left on a tile the pointer has left), nor after Open as: that moves focus into the pane.
  const toPane = useRef(false);
  const openAs = onOpenAs && ((view: 'full' | 'side') => {
    toPane.current = true;
    onOpenAs(view);
  });
  const openMenu = (next: boolean) => {
    if (next) toPane.current = false;
    setOpen(next);
  };
  // The wrapper `render` draws, or the tile's own button or link when it draws no wrapper (typed as Base UI's div).
  const trigger = useRef<HTMLDivElement>(null);
  const control = (): HTMLElement | null => {
    const el = trigger.current;
    return el ? (el.matches(TILE_CONTROL) ? el : el.querySelector<HTMLElement>(TILE_CONTROL)) : null;
  };
  const context = useContextMenuTrigger({
    // Anywhere on the tile (its ⋯ and a gallery picture's add-to-reply too); never the ⋯'s own popup, which React bubbles here.
    itemOf: (target) => (target instanceof Node && trigger.current?.contains(target) ? control() : null),
    idOf: () => attachment.id,
    has: () => !empty,
    buttonFor: control,
    slotOf: () => NO_SLOT,
    stateOf: () => '',
    disabled: empty,
    onTarget: () => {},
  });
  // Shift+F10 stays the rows', cards' and messages' (no new shortcut): the platform's own context-menu key still sends `contextmenu`.
  const { onKeyDown: _key, ...triggerProps } = context.trigger;
  const items = (
    <TileMenuItems attachment={attachment} version={version} fileTile={fileTile} reusable={reusable} onOpenAs={openAs} download={download} pin={pin} onCopyImage={copyImage} menu={menu} onLaunch={(item) => void launch(item)} onCopyPath={() => void copyPath()} />
  );
  // Far from the view (messageArming.tsx): the same ⋯, with no menu behind it yet; a press arms its message and opens
  // the menu. Only the ⋯ changes: the tile (and its right-click menu) stays the same element, so arming never remounts
  // a tile or its picture (a phone's thread would lose its place).
  const plain =
    dots && !empty ? (
      <button
        type="button"
        className="ib-att-more"
        aria-label={`More: ${attachment.name}`}
        aria-haspopup="menu"
        aria-expanded={false}
        // Explicit, as the armed trigger's: Safari's Tab skips a button without one (by default).
        tabIndex={0}
        data-open-in-more={attachment.id}
        onKeyDown={deferMenu ? event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          event.currentTarget.click();
        } : undefined}
        onClick={() => {
          setUsed(true);
          openMenu(true);
          arm.arm();
        }}
      >
        <Icon name="dots" size={16} />
      </button>
    ) : null;
  const more = !arm.armed || (deferMenu && !used)
    ? plain
    : dots && !empty ? (
      <DropdownMenu open={open} onOpenChange={openMenu}>
        <Tip content="More">
          <DropdownMenuTrigger render={<button type="button" className="ib-att-more" aria-label={`More: ${attachment.name}`} data-open-in-more={attachment.id} />}>
            <Icon name="dots" size={16} />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" sideOffset={6} className="min-w-[12rem]" finalFocus={(type) => !toPane.current && type === 'keyboard'} data-open-in-menu={attachment.id}>
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;
  const popup = (
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="isolate z-50 outline-none">
        <ContextMenu.Popup className={TILE_CONTEXT_POPUP} aria-label={attachment.name} data-open-in-menu={attachment.id} data-tile-context="" {...(grid?.popup ?? context.popup)}>
          {items}
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  );
  if (grid) return <>{render(more, <Status status={status} />)}{grid.popup && popup}</>;
  return (
    <ContextMenu.Root {...context.root}>
      <ContextMenu.Trigger ref={trigger} render={render(more, <Status status={status} />)} {...triggerProps} />
      {popup}
    </ContextMenu.Root>
  );
}

interface FullScreenMoreProps {
  triggerRef?: Ref<HTMLButtonElement>;
  from?: string;
  files?: { index: number; total: number; open: () => void } | null;
  keepSide?: () => void;
  onSide?: () => void;
  onHide?: () => void;
  annotate?: { armed: boolean; toggle: () => void } | null;
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  /** Where the window is (as the header's control); absent: no Open in. */
  surface?: OpenInSurface;
  phone: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versionAction: FileVersions | null;
  /**
   * Pin / Unpin as the menu's first item (a phone's HTML page: its toolbar has no room for the pin button). Absent
   * or null: the toolbar draws the pin, or there is none (the tour).
   */
  pin?: { threadId: string; key: string; name: string } | null;
  /** Add to your reply as a menu item, after Pin (a phone's file waiting for approval: Approve took its bar's room). */
  reuse?: boolean;
}

/**
 * Full screen's ⋯ (approval "inbox-one-fullscreen"): with no header left,
 * Open in, Download and the other version live here. On this computer the
 * Open in list is the header's; through the tailnet or on a phone, a new tab.
 */
export function FullScreenMore(props: FullScreenMoreProps) {
  if (props.surface === 'apps') return <FullScreenMoreApps {...props} />;
  return props.surface === 'tab' ? <FullScreenMoreTab {...props} /> : <FullScreenMoreMenu {...props} openIn={null} />;
}

/** Through the tailnet or on a phone: the new tab, and Copy path (the record's path; no server call). */
function FullScreenMoreTab(props: FullScreenMoreProps) {
  const { status, copyPath } = useOpenInActions(props.attachment.path, NO_LAUNCH, NO_REMEMBER);
  return (
    <>
      <FullScreenMoreMenu {...props} openIn={null} onCopyPath={() => void copyPath()} />
      <Status status={status} />
    </>
  );
}

const NO_LAUNCH = async () => ({ ok: false });
const NO_REMEMBER = () => {};

function FullScreenMoreApps(props: FullScreenMoreProps) {
  const { menu, status, launch, copyPath } = useOpenIn(props.attachment, props.version);
  return (
    <>
      <FullScreenMoreMenu
        {...props}
        openIn={
          menu ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel className="text-[11px] text-muted-foreground">Open in</DropdownMenuLabel>
              <OpenInMenuItems kind={props.attachment.kind} missingWord={missingLabel(props.attachment)} menu={menu} onLaunch={(item) => void launch(item)} onCopyPath={() => void copyPath()} />
            </DropdownMenuGroup>
          ) : null
        }
      />
      <Status status={status} />
    </>
  );
}

function FullScreenMoreMenu(props: FullScreenMoreProps & { openIn: React.ReactNode; onCopyPath?: () => void }) {
  const { attachment, version } = props;
  // A source that writes nothing (the tour): no Open in, no Download; the menu says so.
  const source = useInboxFileSource();
  const { writes } = source;
  // Through the tailnet or on a phone (or a server without the app list): a new tab, for HTML and images.
  const tab = writes && props.openIn === null && props.surface !== undefined ? newTabUrl(attachment, version) : null;
  const copyPath = writes && props.openIn === null ? props.onCopyPath : undefined;
  const named = [props.openIn || tab || copyPath ? 'open in' : null, writes ? 'download' : null, props.versionAction ? 'versions' : null].filter(Boolean).join(', ') || 'not in the tour';
  return (
    <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
      <DropdownMenuTrigger
        render={<button ref={props.triggerRef} type="button" className={`ib-fvb ib-fvmore${props.open ? ' ib-open' : ''}`} aria-label={`More: ${named}`} data-full-view-more="" />}
      >
        <Icon name="dots" size={props.phone ? 20 : 17} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side={props.phone ? 'top' : 'bottom'} sideOffset={8} className="min-w-[14rem]" data-full-view-menu={attachment.id}>
        {props.from && <div className="px-2 py-1 text-xs text-muted-foreground max-w-[17rem] break-words" data-header-from="">{props.from}</div>}
        {props.annotate && (
          <DropdownMenuItem className="text-xs" onClick={props.annotate.toggle} data-full-view-pen="">
            <Icon name="pen" size={16} />{props.annotate.armed ? 'Stop annotating' : 'Annotate'}
          </DropdownMenuItem>
        )}
        {props.files && (
          <DropdownMenuItem className="text-xs" onClick={props.files.open} data-file-list="">
            <Icon name="stack" size={16} /><span className="flex-1">Files in this thread</span>
            <span className="text-muted-foreground">{props.files.index + 1} of {props.files.total}</span>
          </DropdownMenuItem>
        )}
        {props.pin && <ArtifactPinMenuItem threadId={props.pin.threadId} artifactKey={props.pin.key} name={props.pin.name} />}
        {props.reuse && <ReuseMenuItem file={attachment} version={version} />}
        {props.openIn}
        {tab && (
          <DropdownMenuItem className="text-xs" render={<a href={tab} target="_blank" rel="noopener noreferrer" />} data-open-in-tab="">
            <Icon name="external" size={15} className="ib-appi ib-glyph" />
            <span className="flex-1">Open in new tab</span>
          </DropdownMenuItem>
        )}
        {copyPath && (
          <DropdownMenuItem className="text-xs" onClick={copyPath} data-open-in-item="copy-path">
            <Icon name="copy" size={15} className="ib-appi ib-glyph" />
            <span className="flex-1">Copy path</span>
          </DropdownMenuItem>
        )}
        {writes && (props.openIn || tab || copyPath) && <DropdownMenuSeparator />}
        {writes ? (
          <DropdownMenuItem className="text-xs" render={<a href={source.downloadUrl(attachment, version)} download={attachment.name} />} data-attachment-download="">
            <Icon name="download" size={15} className="ib-appi ib-glyph" />
            <span className="flex-1">{version === 'sent' ? 'Download the sent version' : 'Download'}</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem className="text-xs" disabled data-full-view-not-in-tour="">
            <Icon name="download" size={15} className="ib-appi ib-glyph" />
            <span className="flex-1">Open in, Download: not in the tour</span>
          </DropdownMenuItem>
        )}
        {props.versionAction && (
          <>
            <DropdownMenuSeparator />
            <VersionItems versions={props.versionAction} />
          </>
        )}
        {(props.keepSide || props.onSide || props.onHide) && <DropdownMenuSeparator />}
        {(props.keepSide || props.onSide) && (
          <DropdownMenuItem className="text-xs" onClick={props.onSide ?? props.keepSide} data-view-side="">
            <Icon name="sideBySide" size={16} />{props.onSide ? 'Side by side' : 'Always open side by side'}
          </DropdownMenuItem>
        )}
        {props.onHide && (
          <DropdownMenuItem className="text-xs" onClick={props.onHide}>
            <Icon name="eyeOff" size={16} />Hide tools
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
