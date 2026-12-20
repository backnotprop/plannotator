import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { StatusMark } from './StatusMark';
import { Menu } from '@base-ui/react/menu';
import { INBOX_CARD_TITLE_MAX, type InboxCardPriority, type InboxInitiative } from '@plannotator/core/inbox-types';
import type { ComposeSessionsModel, ProjectFolder } from '../api';
import { tildePath } from '../format';
import { Icon } from '../icons';
import { Modal } from '../components/Updates';
import { HashtagFieldMenu } from '../components/HashtagFieldMenu';
import { useHashtagPicker, useInitiativeTags } from '../hashtags';
import { ToPicker } from '../compose/ToPicker';
import { ToSessionWords } from '../compose/ToSessionWords';
import { useSessionNames } from '../compose/sessionNames';
import { toNamedWords } from '../compose/toName';
import { composeGroups, composeTargets, findTarget, hostLabel, type ComposeTarget } from '../compose/model';
import { apartTails } from '../compose/sessionApart';
import { NO_PRIORITY, priorityLabel } from './cardPriority';
import { PriorityGlyph, PriorityItems } from './PriorityMark';

/** Where a New card goes: Backlog by default, or straight to an agent (Todo). The Icebox folded into Backlog (Board columns v2). */
export type NewCardMode = 'backlog' | 'send';

export interface NewCardInput {
  title: string;
  notes: string | null;
  /** Links, as typed (each `owner/repo#123` or a URL). */
  refs: string[];
  mode: NewCardMode;
  project: string | null;
  to: ComposeTarget | null;
  /** The initiative the card starts in (the Board's filter, approval "board-initiatives"), or null. */
  initiative: string | null;
  /** The priority the card starts with, or null for none: part of the create, so a card made with one has no separate priority entry. */
  priority: InboxCardPriority | null;
}

/**
 * The links in a links field, split on spaces and commas. A URL keeps the
 * commas inside it (a map's `@37.7,-122.4`, a filter's `a,b`); only a comma
 * that ends it, or one right before another `http(s)://` (`url1,url2` from a
 * spreadsheet cell), is a separator.
 */
export function splitRefs(text: string): string[] {
  return text
    .split(/\s+|,(?=https?:\/\/)/i)
    .flatMap((word) => (/^https?:\/\//i.test(word) ? [word.replace(/,+$/, '')] : word.split(',')))
    .map((word) => word.trim())
    .filter(Boolean);
}

/**
 * New card, as mocked (approval "inbox-board", step 2): a title, notes, the
 * project (or the agent, when sent), links (issues, PRs, any web page), and two plain
 * buttons for where it goes: Backlog (the default, sent to no agent) or Send
 * to an agent (compose's live-session picker; the notes are the message; the
 * card lands in Todo). The main button names the action: "Add to Backlog",
 * "Send to Claude Code". On a phone the dialog is a full screen with
 * Cancel and the action at the top.
 */
export function NewCardDialog({
  projects,
  defaultProject,
  sessions,
  home,
  phone,
  initialMode = 'backlog',
  fixed = null,
  initiatives = [],
  defaultInitiative = null,
  held = false,
  onItsWay = null,
  onClose,
  onCreate,
}: {
  /** The live initiatives: the one the card starts in is named by its id. */
  initiatives?: readonly InboxInitiative[];
  /** The initiative the Board is filtered to: the card starts in it (the × takes it out). */
  defaultInitiative?: string | null;
  /** Sending a card that exists (the opened card's Send to an agent): its title and notes, shown and not edited; only the agent is picked. */
  fixed?: { title: string; notes: string | null } | null;
  projects: readonly ProjectFolder[];
  defaultProject: string | null;
  sessions: ComposeSessionsModel | null;
  home: string | null;
  phone: boolean;
  initialMode?: NewCardMode;
  /** The dialog's save is held: Add waits for it, even after a close and reopen. */
  held?: boolean;
  /**
   * The card a New card already made, on its way to an agent (or sent to one): its destination is settled and its
   * own words are what the form shows, read-only, so the form has nothing to save but its priority. `card` is null
   * only before the attempt has fields to show.
   */
  onItsWay?: { to: string; card: { title: string; notes: string | null; priority: InboxCardPriority | null } | null } | null;
  onClose: () => void;
  /** Resolves to an error to show, or null when the card was made. */
  onCreate: (input: NewCardInput) => Promise<string | null>;
}) {
  const [title, setTitle] = useState(fixed?.title ?? onItsWay?.card?.title ?? '');
  const [notes, setNotes] = useState(fixed?.notes ?? onItsWay?.card?.notes ?? '');
  const [links, setLinks] = useState('');
  const [mode, setMode] = useState<NewCardMode>(initialMode);
  // No priority unless the person picks one; the dialog is new each time it opens, a locked one shows the card's.
  const [priority, setPriority] = useState<InboxCardPriority | null>(onItsWay?.card?.priority ?? null);
  const [project, setProject] = useState<string | null>(defaultProject ?? projects[0]?.id ?? null);
  const [initiative, setInitiative] = useState<string | null>(defaultInitiative && initiatives.some((i) => i.id === defaultInitiative) ? defaultInitiative : null);
  const initiativeName = initiative ? (initiatives.find((i) => i.id === initiative)?.name ?? null) : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameOf = useSessionNames();
  const titleRef = useRef<HTMLInputElement>(null);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const toRef = useRef<HTMLButtonElement>(null);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  // `#` in the title or notes picks the card's initiative (approval "board-hashtags"): the token below says it, and
  // the tag leaves the text (cards show no mark, so a title carries none). A card sent as it is (`fixed`) has none.
  const known = useInitiativeTags();
  const tags = useMemo(() => ({ ...known, initiatives: fixed ? [] : initiatives }), [fixed, initiatives, known]);
  const pickInitiative = (picked: InboxInitiative) => setInitiative(picked.id);
  const titleHash = useHashtagPicker({ text: title, setText: setTitle, fieldRef: titleRef, tags, onPick: pickInitiative, bareEscapeDismisses: true });
  const notesHash = useHashtagPicker({ text: notes, setText: setNotes, fieldRef: notesRef, tags, onPick: pickInitiative, bareEscapeDismisses: true });
  useEffect(() => titleRef.current?.focus(), []);
  const projectRow = projects.find((p) => p.id === project) ?? null;
  const groups = useMemo(() => composeGroups(sessions?.projects ?? [], projectRow ? { id: projectRow.id, root: projectRow.root } : null), [sessions, projectRow]);
  const target = sessions ? findTarget(sessions.projects, chosen) : null;
  const targetName = target && !phone ? nameOf(target) : null;
  // What tells it from another running session that reads the same (compose/sessionApart.ts): To's Tip and spoken name.
  const targetApart = target && targetName && sessions ? (apartTails(composeTargets(sessions.projects), nameOf).get(target.session) ?? null) : null;
  const anyLive = (sessions?.projects ?? []).some((g) => g.sessions.length > 0);
  // A card already on its way has a destination no control changes; its priority can still be saved while the write
  // that made it is out, since the attempt finishes writes one after another; a held save makes a new Add wait.
  const locked = onItsWay !== null;
  const waiting = busy || (held && !locked);

  const action = locked ? 'Save priority' : mode === 'send' ? (target ? `Send to ${hostLabel(target.host, target.runtime)}` : 'Send to an agent') : 'Add to Backlog';
  const submit = async () => {
    if (waiting) return;
    const text = title.replace(/\s+/g, ' ').trim();
    // A locked card has its words and its place already: this save only brings its priority to what the form says.
    if (!locked) {
      if (!text) {
        setError('Give the card a title.');
        titleRef.current?.focus();
        return;
      }
      if (mode === 'send' && !target) {
        setError(anyLive ? 'Choose an agent to send it to.' : 'No agent is running. Add it to Backlog, and send it from the card when one is.');
        (toRef.current ?? titleRef.current)?.focus();
        return;
      }
      if (mode !== 'send' && !project) {
        setError('A card needs a project: an agent’s first message makes one.');
        return;
      }
    }
    setBusy(true);
    setError(null);
    const failed = await onCreate({ title: text, notes: notes.trim() || null, refs: splitRefs(links), mode, project, to: mode === 'send' ? target : null, initiative: fixed ? null : initiative, priority: fixed ? null : priority });
    setBusy(false);
    if (failed) setError(failed);
  };

  // One choice of two: native radios in one group (arrows move it), drawn as plain buttons.
  const modeButton = (value: NewCardMode, icon: 'board' | 'send', label: string, short: string) => (
    <label className="ib-ncd-mode" data-new-card-mode={value} data-on={mode === value ? '' : undefined}>
      <input
        type="radio"
        name={`ib-ncd-mode-${uid}`}
        value={value}
        checked={mode === value}
        aria-label={label}
        onChange={() => {
          setMode(value);
          setError(null);
          if (value === 'send' && !chosen && anyLive) setPicker(true);
        }}
      />
      {value === 'backlog' ? <StatusMark column="backlog" size={15} /> : <Icon name={icon} size={15} />}
      <span aria-hidden="true">{phone ? short : label}</span>
    </label>
  );

  return (
    <Modal labelledBy={`ib-ncd-t-${uid}`} testId="new-card" onClose={onClose} ownKeys className={`ib-ncd${phone ? ' ib-ncd-phone' : ''}`}>
      <form
        className="ib-ncd-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="ib-ncd-head">
          {phone && (
            <button type="button" className="ib-ncd-bar" onClick={onClose}>
              Cancel
            </button>
          )}
          <h2 id={`ib-ncd-t-${uid}`}>{fixed ? 'Send to an agent' : 'New card'}</h2>
          {phone ? (
            <button type="submit" className="ib-ncd-bar ib-strong" disabled={waiting} data-new-card-add="">
              {locked ? 'Save' : mode === 'send' ? 'Send' : 'Add'}
            </button>
          ) : (
            <button type="button" className="ib-ncd-x" aria-label="Close" onClick={onClose}>
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
        <div className="ib-ncd-body">
          <label className="ib-sr" htmlFor={`ib-ncd-title-${uid}`}>
            Title
          </label>
          <div className="ib-hashwrap">
            {titleHash.menu && <HashtagFieldMenu id={`ib-ncd-hash-t-${uid}`} field={titleRef.current} menu={titleHash.menu} onSelect={titleHash.select} />}
            <input
              id={`ib-ncd-title-${uid}`}
              ref={titleRef}
              className="ib-ncd-title"
              type="text"
              placeholder="Title"
              value={title}
              maxLength={INBOX_CARD_TITLE_MAX}
              onChange={(event) => {
                setTitle(event.target.value);
                titleHash.onSelect();
              }}
              onSelect={titleHash.onSelect}
              onKeyDown={(event) => {
                if (titleHash.onKeyDown(event)) event.stopPropagation();
              }}
              readOnly={fixed !== null || locked}
              role={titleHash.menu ? 'combobox' : undefined}
              aria-expanded={titleHash.menu ? true : undefined}
              aria-controls={titleHash.menu ? `ib-ncd-hash-t-${uid}` : undefined}
              aria-activedescendant={titleHash.menu?.activeIndex != null ? `ib-ncd-hash-t-${uid}-option-${titleHash.menu.activeIndex}` : undefined}
              data-new-card-title=""
            />
          </div>
          <label className="ib-sr" htmlFor={`ib-ncd-notes-${uid}`}>
            Notes
          </label>
          <div className="ib-hashwrap ib-hashwrap-notes">
            {notesHash.menu && <HashtagFieldMenu id={`ib-ncd-hash-n-${uid}`} field={notesRef.current} menu={notesHash.menu} onSelect={notesHash.select} />}
            <textarea
              id={`ib-ncd-notes-${uid}`}
              ref={notesRef}
              className="ib-ncd-notes"
              placeholder={mode === 'send' ? 'Notes: what the agent should do. They are the message it gets.' : 'Notes (optional)'}
              value={notes}
              onChange={(event) => {
                setNotes(event.target.value);
                notesHash.onSelect();
              }}
              onSelect={notesHash.onSelect}
              onKeyDown={(event) => {
                if (notesHash.onKeyDown(event)) event.stopPropagation();
              }}
              readOnly={fixed !== null || locked}
              role={notesHash.menu ? 'combobox' : undefined}
              aria-expanded={notesHash.menu ? true : undefined}
              aria-controls={notesHash.menu ? `ib-ncd-hash-n-${uid}` : undefined}
              aria-activedescendant={notesHash.menu?.activeIndex != null ? `ib-ncd-hash-n-${uid}-option-${notesHash.menu.activeIndex}` : undefined}
              data-new-card-notes=""
            />
          </div>
          {fixed === null && !locked && (
          <label className="ib-ncd-links">
            <Icon name="link" size={15} />
            <span className="ib-sr">Links</span>
            <input
              type="text"
              // Any web link, or GitHub's owner/repo#123; a phone's narrow field keeps the short form whole.
              placeholder={phone ? 'Paste links' : 'Paste links, or owner/repo#123'}
              value={links}
              onChange={(event) => setLinks(event.target.value)}
              data-new-card-links=""
            />
          </label>
          )}
        </div>
        <div className="ib-ncd-row">
          {locked ? (
            <span className="ib-ncd-locked" data-new-card-locked={onItsWay.to} role="status">
              <Icon name="send" size={15} />
              Already on its way to {onItsWay.to}. Only its priority changes now.
            </span>
          ) : mode === 'send' ? (
            <>
              <span className="ib-ncd-l">To</span>
              {sessions && !anyLive ? (
                <span className="ib-ncd-none" data-new-card-to="none">
                  <Icon name="info" size={15} />
                  No agent is running
                </span>
              ) : (
                <button
                  ref={toRef}
                  type="button"
                  className="ib-cp-tobtn"
                  data-compose-to={target ? target.session : 'choose'}
                  aria-haspopup="listbox"
                  aria-expanded={picker}
                  aria-label={target ? `To: ${toNamedWords(target, targetName, null, targetApart)}. Change` : sessions ? 'To: choose an agent' : 'To: looking for live agents'}
                  onClick={() => sessions && setPicker((open) => !open)}
                >
                  {/* Named first, as its list names it (compose/sessionNames.tsx); a phone as before. */}
                  {target ? (
                    <ToSessionWords target={target} name={targetName} machine={null} apart={targetApart} />
                  ) : (
                    <span className="ib-cp-tod">{sessions ? 'Choose an agent' : 'Looking for live agents…'}</span>
                  )}
                  <Icon name="chevD" size={14} />
                </button>
              )}
            </>
          ) : (
            <>
              <span className="ib-ncd-l">In</span>
              <ProjectPicker projects={projects} project={projectRow} home={home} onPick={setProject} />
            </>
          )}
          {fixed === null && !locked && initiativeName && (
            // Made on a Board filtered to an initiative: the card starts in it; × takes it out.
            <span className="ib-bflt-tok ib-ncd-ini" data-new-card-initiative={initiative ?? ''}>
              <Icon name="hash" size={13} />
              <span className="ib-bflt-tok-l" dir="auto">
                {initiativeName}
              </span>
              <button type="button" className="ib-bflt-tok-x" aria-label={`Not in ${initiativeName}`} onClick={() => setInitiative(null)} data-new-card-initiative-clear="">
                <Icon name="x" size={12} />
              </button>
            </span>
          )}
        </div>
        {picker && mode === 'send' && !locked && (
          <div className="ib-ncd-pick">
            <ToPicker
              includeWorkers
              groups={groups}
              selected={chosen}
              home={home}
              phone={phone}
              onPick={(picked) => {
                setChosen(picked.session);
                setPicker(false);
                setError(null);
                toRef.current?.focus();
              }}
              onClose={() => {
                setPicker(false);
                toRef.current?.focus();
              }}
            />
          </div>
        )}
        {error && (
          <p className="ib-error ib-ncd-err" role="alert" data-new-card-error="">
            {error}
          </p>
        )}
        <div className="ib-ncd-foot">
          {fixed === null && !locked && (
            <div className="ib-ncd-modes" role="radiogroup" aria-label="Where it goes">
              {modeButton('backlog', 'board', 'Backlog', 'Backlog')}
              {modeButton('send', 'send', 'Send to an agent', 'Agent')}
            </div>
          )}
          {fixed === null && <NewCardPriority priority={priority} onPick={setPriority} phone={phone} />}
          {!phone && (
            <>
              <span className="ib-bsp" />
              <button type="button" className="ib-btn ib-ghost" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="ib-btn ib-pri" disabled={waiting} data-new-card-add="">
                {!locked && mode === 'send' && <Icon name="send" size={15} />}
                {action}
              </button>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}

/**
 * New card's priority, beside where it goes and outside the Backlog/Send radio
 * group: the same choices, glyphs and words as a card's Priority menu, portaled
 * into the dialog like the project menu (`.pn-inbox` is behind the modal).
 */
function NewCardPriority({ priority, onPick, phone }: { priority: InboxCardPriority | null; onPick: (priority: InboxCardPriority | null) => void; phone: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger ref={trigger} className="ib-ncd-prio" data-new-card-priority="" aria-label={`Priority: ${priorityLabel(priority)}. Change`}>
        <span className="ib-prio" data-priority={priority ?? NO_PRIORITY} aria-hidden="true">
          <PriorityGlyph priority={priority} />
        </span>
        <span className="ib-ncd-prio-l">{priorityLabel(priority)}</span>
        <Icon name="chevD" size={13} />
      </Menu.Trigger>
      <Menu.Portal container={typeof document !== 'undefined' ? (document.querySelector('dialog[data-dialog="new-card"]') as HTMLElement | null) ?? undefined : undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="top" align="start" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup
            className="ib-pm ib-bflt-menu"
            aria-label="Priority"
            data-new-card-priority-menu=""
            // Escape closes this menu first, not the dialog under it, and puts focus back on Priority.
            onKeyDownCapture={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              trigger.current?.focus();
            }}
          >
            <PriorityItems card={{ priority }} onPick={onPick} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The project a Backlog card goes in: a menu of the sidebar's projects. */
function ProjectPicker({ projects, project, home, onPick }: { projects: readonly ProjectFolder[]; project: ProjectFolder | null; home: string | null; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!project) return <span className="ib-ncd-none">No project yet</span>;
  const label = (
    <>
      <Icon name="folder" size={15} />
      <b dir="auto" className="ib-ncd-pname">
        {project.name}
      </b>
      <span className="ib-cp-tod">{tildePath(project.root, home)}</span>
    </>
  );
  if (projects.length < 2) return <span className="ib-ncd-proj">{label}</span>;
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger className="ib-cp-tobtn" aria-label={`Project: ${project.name}. Change`} data-new-card-project={project.id}>
        {label}
        <Icon name="chevD" size={14} />
      </Menu.Trigger>
      <Menu.Portal container={typeof document !== 'undefined' ? (document.querySelector('dialog[data-dialog="new-card"]') as HTMLElement | null) ?? undefined : undefined}>
        <Menu.Positioner className="ib-pm-pos" side="top" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm" aria-label="Project">
            {projects.map((p) => (
              <Menu.Item key={p.id} className="ib-pmi" label={p.name} onClick={() => onPick(p.id)}>
                <Icon name={p.id === project.id ? 'check' : 'folder'} size={15} />
                <span dir="auto">{p.name}</span>
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
