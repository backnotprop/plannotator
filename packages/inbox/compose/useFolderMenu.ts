import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type ComponentProps } from 'react';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { parseInboxGitUrl, type InboxGitRepo } from '@plannotator/core/inbox-git-url';
import { inboxApi, type CloneReach, type CloneTargetAnswer } from '../api';
import { tildePath } from '../format';
import { filterLaunchProjects, otherFolderMatches, scratchMatches, SCRATCH_PICK, type LaunchProject } from './model';
import type { HomeFolderBrowser } from './HomeFolderBrowser';
import type { ToMachine } from './toMachines';
import { cleanPastedPath, homeRelative, looksLikePath, unpluggedDrive, type FolderDrive } from './homeFolders';

/**
 * What the folder menu knows and does, apart from how it draws (FolderMenu.tsx, the menu under To; WherePanel.tsx,
 * New message's where panel): the filter and what it finds, the clone rows a git URL gives (C1-C17), a path in the
 * filter (B4), the drives, the folder browser opened in place and the way back from it. Both draw from this, so a rule
 * here holds in both. The rules themselves are told in FolderMenu.tsx's comment.
 */

/** "New scratch folder" in one place: the folder a Send would make, its root, and whether the agent trusts the root. */
export interface ScratchRow {
  folder: string;
  root: string;
  trusted: boolean;
  agentName: string;
}

/** One machine's group (remote launch). */
export interface FolderGroup {
  /** The machine's id, or null for this computer. */
  machine: string | null;
  name: string;
  /** After the name in the caption: "this computer", "asleep". */
  quiet: string | null;
  home: string | null;
  projects: readonly LaunchProject[];
  /** The project the person last started an agent in there: "· you started it here last". */
  last: string | null;
  scratch: ScratchRow | null;
  /** The agent can't start there: one disabled line instead of its projects, with what to do there (`fix`) under it. */
  notice: { line: string; command: string | null; fix?: string | null } | null;
  /** That machine is asleep: its folder browser reads nothing. */
  asleep?: boolean;
  /** Where that machine clones a repo with no setting (`~/…`, from its launch block), for its row while it can't be asked. */
  cloneInto?: string | null;
  /** The drives it has mounted (its launch block's): a row each, and the browser's places. Absent: an older Inbox. */
  drives?: readonly FolderDrive[] | null;
  /** "Choose in Finder…" in its browser: this computer, its own window, macOS. */
  finder?: boolean;
}

/** A clone picked: the URL as pasted, the repo it names, and its own folder on that machine (`~/…`). */
export interface ClonePick {
  url: string;
  repo: InboxGitRepo;
  folder: string;
  name: string;
  machine: string | null;
}

/** What compose (or another host) hands the folder menu and the where panel. */
export interface FolderMenuProps {
  projects: readonly LaunchProject[];
  selected: string | null;
  /** The machine of the project To names (null: this computer). */
  selectedMachine?: string | null;
  home: string | null;
  phone: boolean;
  onPick: (project: LaunchProject, machine: string | null) => void;
  /**
   * "New scratch folder": the folder a Send would make and its root (`~/…`), whether the agent (`agentName`)
   * trusts the root already, else the row names the root and says how the first start asks for it. Null: no row.
   */
  scratch?: ScratchRow | null;
  onScratch?: (machine: string | null) => void;
  onClose: () => void;
  /** Linked machines: the projects grouped by machine, each with its caption. Absent or null: one list, as always. */
  groups?: readonly FolderGroup[] | null;
  /**
   * "Another folder on <machine>…": a folder under that machine's home (`~/…`) was picked; `create`: the Send makes it
   * (Create a folder). Absent: no such row.
   */
  onFolder?: (folder: string, name: string, machine: string | null, create: boolean) => void;
  /** The folder browser's path as last typed, per machine (`''` for this computer), kept while compose is open. */
  kept?: Map<string, string>;
  /** The folder To names now, when it is one of these: the browser opens there on its machine. */
  folderPicked?: { folder: string; machine: string | null } | null;
  /** A git URL's clone row picked (C1-C17). Absent: a URL is words to find a project by. */
  onClone?: (pick: ClonePick) => void;
  /** The agent To names, for the line under the clone rows ("Claude Code starts when the clone is done."). */
  agentName?: string | null;
  /** Without linked machines: where this computer clones a repo with no setting (`~/…`). */
  cloneInto?: string | null;
  /** The filter as it opens: a clone pick's URL, so switching machine is one press (D4, D7). */
  initialQuery?: string;
  /** The clone To names now: ✓ on its machine's clone row. */
  clonePicked?: { folder: string; machine: string | null } | null;
  /** Without linked machines: this computer's drives (its launch block's). */
  drives?: readonly FolderDrive[] | null;
  /** Without linked machines: "Choose in Finder…" in the browser (this computer's own window, macOS). */
  finder?: boolean;
  /** The where panel's computer rail: each machine as To's picker sees it, for "this computer" / "2 running" under its name. */
  machines?: readonly ToMachine[];
}

/** The folder browser's pick key in the keys' walk: never a project id (`prj_…`) or the scratch pick. */
export const OTHER_PICK = '~other';
/** A machine's clone row, and its "Clone into another folder…", in the keys' walk. */
export const CLONE_PICK = '~clone';
export const CLONE_OTHER_PICK = '~clone-other';
/** A drive's row in the keys' walk. */
export const drivePick = (drive: FolderDrive) => `~drive:${drive.path}`;

/** One machine's clone row: where it would clone the repo (`target`), or a guess while it can't be asked. */
export interface CloneRow {
  path: string;
  name: string;
  already: boolean;
  taken: string | null;
  /** Its quiet check: that machine's git can't sign in to the host (C11). */
  cantSignIn: boolean;
}

export type FolderRow =
  | { key: string; kind: 'project'; project: LaunchProject; group: FolderGroup }
  | { key: string; kind: 'scratch'; scratch: ScratchRow; group: FolderGroup }
  | { key: string; kind: 'other'; group: FolderGroup }
  | { key: string; kind: 'drive'; drive: FolderDrive; group: FolderGroup }
  | { key: string; kind: 'clone'; clone: CloneRow; group: FolderGroup }
  | { key: string; kind: 'cloneOther'; group: FolderGroup };

/** One machine's part of what the filter finds. */
export interface ShownGroup {
  group: FolderGroup;
  projects: LaunchProject[];
  scratch: ScratchRow | null;
  notice: FolderGroup['notice'];
  other: boolean;
  drives: FolderDrive[];
  /** A path in the filter, as that machine reads it (`~/…`): "Another folder…" opens there. */
  path: string | null;
  clone: CloneRow | null;
  cloneOther: boolean;
}

/** How long a pasted URL settles before each machine is asked where it would clone it (a folder read, cheap). */
const CLONE_ASK_MS = 150;
/**
 * How long the URL must stay as it is before each machine checks it can read the repo: a network `git ls-remote`, so
 * a URL being typed (every prefix of `github.com/acme/billing-api` reads as a repo) is checked once, when the typing
 * stops, never per key. A paste settles at once and is checked after this.
 */
const CLONE_CHECK_MS = 700;
/** The checks' answers, by machine and URL, for a minute: the same URL again (typed back, reopened) asks no machine again. */
const reachKnown = new Map<string, { reach: CloneReach; at: number }>();
const REACH_KEEP_MS = 60_000;
/** Tests: each starts with no check answered. */
export function resetCloneChecksForTests(): void {
  reachKnown.clear();
}

/**
 * Each awake machine's answers for a pasted repo: where it would clone it, and the quiet check (C11). Keyed by machine
 * (`''`: this computer); an answer for another URL is dropped.
 */
function useCloneReads(repo: InboxGitRepo | null, url: string, machines: readonly (string | null)[]) {
  const [reads, setReads] = useState<{ url: string; targets: Map<string, CloneTargetAnswer>; reach: Map<string, CloneReach> }>({ url: '', targets: new Map(), reach: new Map() });
  const key = machines.map((m) => m ?? '').join(',');
  useEffect(() => {
    if (!repo) return;
    const controller = new AbortController();
    let live = true;
    const known = new Map<string, CloneReach>();
    for (const machine of machines) {
      const answer = reachKnown.get(`${machine ?? ''}|${repo.url}`);
      if (answer && Date.now() - answer.at < REACH_KEEP_MS) known.set(machine ?? '', answer.reach);
    }
    setReads({ url, targets: new Map(), reach: known });
    const timer = setTimeout(() => {
      // An unknown host is only checked (C8): where it would go is asked once it reads as a repo.
      if (repo.unchecked) return;
      for (const machine of machines) {
        const id = machine ?? '';
        inboxApi.cloneTarget(url, null, machine, controller.signal).then(
          (answer) => live && setReads((was) => (was.url === url ? { ...was, targets: new Map(was.targets).set(id, answer) } : was)),
          () => {},
        );
      }
    }, CLONE_ASK_MS);
    const check = setTimeout(() => {
      for (const machine of machines) {
        const id = machine ?? '';
        if (known.has(id)) continue;
        inboxApi.cloneCheck(url, machine, controller.signal).then(
          (answer) => {
            reachKnown.set(`${id}|${repo.url}`, { reach: answer.reach, at: Date.now() });
            if (live) setReads((was) => (was.url === url ? { ...was, reach: new Map(was.reach).set(id, answer.reach) } : was));
          },
          () => {},
        );
      }
    }, CLONE_CHECK_MS);
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(check);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo?.url, url, key]);
  return reads.url === url ? reads : { url, targets: new Map<string, CloneTargetAnswer>(), reach: new Map<string, CloneReach>() };
}

export const rowKey = (machine: string | null, id: string) => `${machine ?? ''}:${id}`;

/** The folder menu's rows in its own order: per group, projects, scratch, "Another folder…", drives, the clone rows. */
export const menuRows = (shown: readonly ShownGroup[]): FolderRow[] =>
  shown.flatMap((g) => [
    ...g.projects.map((project) => ({ key: rowKey(g.group.machine, project.id), kind: 'project' as const, project, group: g.group })),
    ...(g.scratch ? [{ key: rowKey(g.group.machine, SCRATCH_PICK), kind: 'scratch' as const, scratch: g.scratch, group: g.group }] : []),
    ...(g.other ? [{ key: rowKey(g.group.machine, OTHER_PICK), kind: 'other' as const, group: g.group }] : []),
    ...g.drives.map((drive) => ({ key: rowKey(g.group.machine, drivePick(drive)), kind: 'drive' as const, drive, group: g.group })),
    ...(g.clone ? [{ key: rowKey(g.group.machine, CLONE_PICK), kind: 'clone' as const, clone: g.clone, group: g.group }] : []),
    ...(g.cloneOther ? [{ key: rowKey(g.group.machine, CLONE_OTHER_PICK), kind: 'cloneOther' as const, group: g.group }] : []),
  ]);

/** Under an untrusted "New scratch folder" row: what "trust it once" asks of the person. */
export function untrustedHint(scratch: { root: string; agentName: string }): string {
  return `${scratch.agentName} doesn't trust ${scratch.root} yet. Your first Send asks you to trust it once; after that every scratch folder there starts.`;
}

/**
 * The folder menu's state and acts. `arrange` orders (and may narrow) the rows the keys walk: the menu's own order by
 * default; the where panel walks one computer's projects, then its foot.
 */
export function useFolderMenu(props: FolderMenuProps, arrange: (shown: readonly ShownGroup[], query: string) => FolderRow[] = menuRows) {
  const { projects, selected, selectedMachine = null, home, phone, onPick, scratch, onScratch, groups, onFolder, folderPicked = null, kept, onClone, cloneInto = null, initialQuery = '', clonePicked = null, drives = null, finder = false } = props;
  const [query, setQuery] = useState(initialQuery);
  // The folder browser open in place of the list, for one machine's group: by its id (null: this computer), so the
  // browser always sees that machine as it is now (asleep since, or gone).
  const [otherId, setOtherId] = useState<string | null | undefined>(undefined);
  const grouped = !!groups;
  // Without linked machines: one group with no caption, so the menu is exactly what it was.
  const all = useMemo<readonly FolderGroup[]>(
    () => groups ?? [{ machine: null, name: '', quiet: null, home, projects, last: null, scratch: scratch && onScratch ? scratch : null, notice: null, cloneInto, drives, finder }],
    [groups, home, projects, scratch, onScratch, cloneInto, drives, finder],
  );
  const other = otherId === undefined ? null : (all.find((group) => group.machine === otherId) ?? null);
  // A path in the filter (B4): the projects under it, and each machine's "Another folder…" opens there.
  // The paste was cleaned once already (its escapes read): what the filter holds keeps its backslashes now.
  const typedPath = looksLikePath(query) ? cleanPastedPath(query, null, { unescape: false }) : null;
  // A git URL in the filter (C1-C17): each machine's clone row. A bare `acme/billing-api` stays a project search (C3).
  const git = onClone && typedPath === null ? parseInboxGitUrl(query) : null;
  const repo = git?.kind === 'repo' ? git : null;
  const askable = useMemo(() => (repo ? all.filter((g) => !g.notice && !g.asleep).map((g) => g.machine) : []), [repo, all]);
  const cloneReads = useCloneReads(repo, query.trim(), askable);
  // An unknown host (C7, C8): offered once a machine's git reads it as a repo; said when none can.
  const checkedReach = repo?.unchecked ? (askable.length > 0 ? cloneReads.reach.get(askable[0] ?? '') : undefined) : 'ok';
  const repoShown = !!repo && (checkedReach === 'ok' || checkedReach === 'auth');
  const gitLine = !git
    ? null
    : git.kind === 'account'
      ? `${git.host}/${git.owner} is an account, not a repo. Paste the repo's URL.`
      : git.kind === 'notrepo'
        ? `${git.text.replace(/^https?:\/\//, '')} isn't a git repo.`
        : repo!.unchecked && checkedReach === undefined
          ? null
          : repoShown
            ? null
            : `${query.trim().replace(/^https?:\/\//, '')} isn't a git repo.`;
  const checking = !!repo?.unchecked && checkedReach === undefined && askable.length > 0 ? `Checking ${repo.host}…` : null;
  /** One machine's clone row: as it answered, else a guess from its clone folder (asleep, or not answered yet). */
  const cloneRowOf = (group: FolderGroup): CloneRow => {
    const id = group.machine ?? '';
    const answer = cloneReads.targets.get(id);
    const cantSignIn = cloneReads.reach.get(id) === 'auth';
    if (answer) return { path: answer.path, name: answer.name, already: answer.state === 'already', taken: answer.taken, cantSignIn };
    const into = (group.cloneInto ?? '~').replace(/\/+$/, '');
    return { path: `${into}/${repo!.repo}`, name: repo!.repo, already: false, taken: null, cantSignIn };
  };
  // Where "Another folder…" opened the browser from: a path in the filter, else the path kept for that machine.
  const [openAt, setOpenAt] = useState<string | null>(null);
  // Its machine left the menu (unlinked): back to the list.
  useEffect(() => {
    if (otherId !== undefined && !other) setOtherId(undefined);
  }, [otherId, other]);
  const shown = useMemo<ShownGroup[]>(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return all
      .map((group): ShownGroup => {
        // A machine's name picks its whole group ("mini").
        const named = grouped && words.length > 0 && words.every((w) => group.name.toLowerCase().includes(w));
        if (git) {
          // A git URL: each machine's clone row (an asleep one's too: it clones when it's back), never its projects.
          const offered = repoShown && !group.notice;
          return { group, projects: [], scratch: null, notice: repoShown ? group.notice : null, other: false, drives: [], path: null, clone: offered ? cloneRowOf(group) : null, cloneOther: offered && !group.asleep && !cloneRowOf(group).already };
        }
        if (typedPath !== null) {
          // A path: its projects (by where they are on that machine), and "Another folder…" carrying the path.
          const at = homeRelative(typedPath, group.home).replace(/\/+$/, '');
          const under = group.projects.filter((p) => {
            const folder = tildePath(p.root, group.home);
            return folder === at || folder.startsWith(`${at}/`);
          });
          return { group, projects: under, scratch: null, notice: null, other: !!onFolder && !group.notice && !group.asleep, drives: [], path: homeRelative(typedPath, group.home), clone: null, cloneOther: false };
        }
        return {
          group,
          projects: named ? [...group.projects] : filterLaunchProjects(group.projects, query),
          scratch: group.scratch && (named || scratchMatches(query)) ? group.scratch : null,
          notice: group.notice && (named || words.length === 0) ? group.notice : null,
          // A group that offers anything to start in (not a machine's notice) ends with "Another folder on <machine>…".
          // Not for an asleep machine: its folders can't be read, and its caption already says it is asleep.
          other: !!onFolder && !group.notice && !group.asleep && (named || otherFolderMatches(query)),
          // Its drives, after "Another folder…": all of them with no words, else the ones the words name.
          drives:
            onFolder && !group.notice && !group.asleep
              ? (group.drives ?? []).filter((d) => d.shortcut !== false && (named || words.length === 0 || words.every((w) => d.name.toLowerCase().includes(w) || (d.network === true && 'network drive'.includes(w)))))
              : [],
          path: null,
          clone: null,
          cloneOther: false,
        };
      })
      .filter((g) => g.projects.length > 0 || g.scratch || g.notice || g.other || g.drives.length > 0 || g.clone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, grouped, query, onFolder, typedPath, git, repoShown, cloneReads]);
  const rows = arrange(shown, query);
  const ids = rows.map((row) => row.key);
  // A project on a drive that isn't plugged in is said, never picked: its row is skipped by the keys and the pointer.
  const unpickable = (row: FolderRow | undefined) => row?.kind === 'project' && !row.project.exists && unpluggedDrive(row.project.root, row.group.drives) !== null;
  const [hlId, setHlId] = useState<string | null>(clonePicked && initialQuery ? rowKey(clonePicked.machine, CLONE_PICK) : selected ? rowKey(selectedMachine, selected) : null);
  // The row to highlight when the filter changes next, instead of its first (a URL back from the folder field: B5).
  const nextHl = useRef<string | null>(null);
  // The folder browser in clone mode ("Clone into another folder…"), or as "Another folder…".
  const [browseClone, setBrowseClone] = useState<{ url: string; repo: InboxGitRepo; at: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (nextHl.current) {
      setHlId(nextHl.current);
      nextHl.current = null;
    } else if (query !== '' && !(initialQuery && query === initialQuery)) setHlId(ids[0] ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  /** The row the browser's back arrow returns to: "Another folder…", or the drive row it was opened from. */
  const [backTo, setBackTo] = useState<string | null>(null);
  /** Into a machine's folder browser: at the path in the filter, else where it was left (D2). */
  const openOther = (machine: string | null) => {
    const path = shown.find((g) => g.group.machine === machine)?.path ?? null;
    setBrowseClone(null);
    setOpenAt(path);
    setBackTo(null);
    setOtherId(machine);
  };
  /** A drive's row: that machine's folder browser, at the drive. */
  const openDrive = (machine: string | null, drive: FolderDrive) => {
    setBrowseClone(null);
    setOpenAt(`${drive.path}/`);
    setBackTo(rowKey(machine, drivePick(drive)));
    setOtherId(machine);
  };
  /** "Clone into another folder…": that machine's folder browser in clone mode, at its clone folder (C14). */
  const openCloneOther = (group: FolderGroup) => {
    if (!repo) return;
    const answer = cloneReads.targets.get(group.machine ?? '');
    const into = (answer?.into ?? group.cloneInto ?? '~').replace(/\/+$/, '');
    setBrowseClone({ url: query.trim(), repo, at: `${into}/` });
    setOtherId(group.machine);
  };
  const pickClone = (group: FolderGroup, clone: CloneRow) => {
    if (!repo) return;
    // The same repo there already (C9): it starts in that folder, as any folder that is there.
    if (clone.already) onFolder?.(clone.path, clone.name, group.machine, false);
    else onClone?.({ url: query.trim(), repo, folder: clone.path, name: clone.name, machine: group.machine });
  };
  const choose = (row: FolderRow) => {
    if (unpickable(row)) return;
    if (row.kind === 'scratch') onScratch?.(row.group.machine);
    else if (row.kind === 'other') openOther(row.group.machine);
    else if (row.kind === 'drive') openDrive(row.group.machine, row.drive);
    else if (row.kind === 'clone') pickClone(row.group, row.clone);
    else if (row.kind === 'cloneOther') openCloneOther(row.group);
    else onPick(row.project, row.group.machine);
  };

  // A path pasted into the filter reads as the person meant it (quotes, `file://`, Terminal's escapes); words paste as words.
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const raw = event.clipboardData?.getData('text') ?? '';
    if (!looksLikePath(raw)) return;
    event.preventDefault();
    const input = event.currentTarget;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    setQuery(input.value.slice(0, start) + cleanPastedPath(raw) + input.value.slice(end));
  };

  const copy = async (command: string, key: string) => {
    const ok = await copyTextToClipboard(command);
    setCopied(ok ? key : null);
    if (ok) setTimeout(() => setCopied((was) => (was === key ? null : was)), 1500);
  };

  /** The folder browser's props while one is open in place of the list (HomeFolderBrowser.tsx), else null. */
  const browser: ComponentProps<typeof HomeFolderBrowser> | null = other
    ? {
        machine: { id: other.machine, name: grouped ? other.name : null, asleep: other.asleep === true, home: other.home, drives: other.drives ?? null, finder: other.finder === true && !phone },
        phone,
        clone: browseClone ? { url: browseClone.url, repo: browseClone.repo.repo } : null,
        initialPath: browseClone
          ? browseClone.at
          : (openAt ?? kept?.get(other.machine ?? '') ?? (folderPicked && folderPicked.machine === other.machine ? `${folderPicked.folder.replace(/\/+$/, '')}/` : undefined)),
        onTyped: (typed) => {
          if (!browseClone) kept?.set(other.machine ?? '', typed);
        },
        onBack: () => {
          setHlId(browseClone ? rowKey(other.machine, CLONE_OTHER_PICK) : (backTo ?? rowKey(other.machine, OTHER_PICK)));
          setBrowseClone(null);
          setOtherId(undefined);
        },
        onGitUrl: onClone
          ? (url) => {
              // A git URL in the folder field (B5): back to the list, on that machine's clone row.
              nextHl.current = rowKey(other.machine, CLONE_PICK);
              setQuery(url);
              setBrowseClone(null);
              setOtherId(undefined);
            }
          : undefined,
        onPick: (folder, name, how) => {
          if (how === 'clone' && browseClone) onClone?.({ url: browseClone.url, repo: browseClone.repo, folder, name, machine: other.machine });
          else onFolder?.(folder, name, other.machine, how === 'create');
        },
      }
    : null;
  const browserKey = browseClone ? `clone:${browseClone.url}` : 'folder';

  return { query, setQuery, grouped, all, other, browser, browserKey, git, repo, repoShown, gitLine, checking, shown, rows, ids, unpickable, hlId, setHlId, choose, openOther, openDrive, openCloneOther, pickClone, onPaste, copy, copied };
}
