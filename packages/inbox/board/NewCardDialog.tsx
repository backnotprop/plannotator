import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { StatusMark } from './StatusMark';
import { Menu } from '@base-ui/react/menu';
import { INBOX_CARD_TITLE_MAX, type InboxInitiative } from '@plannotator/core/inbox-types';
import type { ComposeSessionsModel, MachineView, ProjectFolder } from '../api';
import { tildePath } from '../format';
import { Icon } from '../icons';
import { Modal } from '../components/Updates';
import { HashtagFieldMenu } from '../components/HashtagFieldMenu';
import { useHashtagPicker, useInitiativeTags } from '../hashtags';
import { parseInboxCardRef } from '../../shared/inbox/card-refs';
import { useBoardLayout } from './boardColumns';
import type { BoardColumnsLayout } from './boardColumnsModel';
import { GiveButton } from './CardStatus';
import { useFocusBack } from './focusBack';
import type { CardAgent } from './cardRoute';
import type { GivePlaces, GiveTrust } from './giveCard';
import { GiveList } from './GiveList';

const NO_MACHINES: readonly MachineView[] = [];

export interface NewCardInput {
  title: string;
  notes: string | null;
  /** Links, as typed (each `owner/repo#123` or a URL). */
  refs: string[];
  /** The person's column it goes in; given to an agent, it goes on to In progress. */
  lane: string;
  project: string | null;
  /** The agent it is given to: the card is made on that agent's computer. */
  agent: CardAgent | null;
  trust: GiveTrust | null;
  /** The initiative the card starts in (the Board's filter, approval "board-initiatives"), or null. */
  initiative: string | null;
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
 * New card: a title, notes, links and its project; the column it goes in (Backlog unless the person picks another),
 * and the same "Give to an agent" as on a card, which adds it and gives it at once. On a phone the dialog is a full
 * screen with Cancel and Add at the top.
 */
export function NewCardDialog({
  projects,
  defaultProject,
  sessions,
  machines: allMachines = NO_MACHINES,
  home,
  phone,
  cardId,
  places,
  initiatives = [],
  defaultInitiative = null,
  onClose,
  onCreate,
}: {
  /** The live initiatives: the one the card starts in is named by its id. */
  initiatives?: readonly InboxInitiative[];
  /** The initiative the Board is filtered to: the card starts in it (the × takes it out). */
  defaultInitiative?: string | null;
  projects: readonly ProjectFolder[];
  defaultProject: string | null;
  sessions: ComposeSessionsModel | null;
  /** This computer and the linked ones, for a new card. */
  machines?: readonly MachineView[];
  home: string | null;
  phone: boolean;
  /** The id the card gets: its message names it. */
  cardId: string;
  places: GivePlaces;
  onClose: () => void;
  /** Resolves to an error to show, or null when the card was made. */
  onCreate: (input: NewCardInput) => Promise<string | null>;
}) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [links, setLinks] = useState('');
  const layout = useBoardLayout();
  const [lane, setLane] = useState(() => (layout.columns.find((c) => c.counts_as === 'backlog') ?? layout.columns[0]!).id);
  const column = layout.columns.find((c) => c.id === lane) ?? layout.columns[0]!;
  const [project, setProject] = useState<string | null>(defaultProject ?? projects[0]?.id ?? null);
  const [initiative, setInitiative] = useState<string | null>(defaultInitiative && initiatives.some((i) => i.id === defaultInitiative) ? defaultInitiative : null);
  const initiativeName = initiative ? (initiatives.find((i) => i.id === initiative)?.name ?? null) : null;
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  useFocusBack(footRef, titleRef, picker);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const uid = useId().replace(/[^A-Za-z0-9_-]/g, '');
  // `#` in the title or notes picks the card's initiative (approval "board-hashtags"): the token below says it, and
  // the tag leaves the text (cards show no mark, so a title carries none).
  const known = useInitiativeTags();
  const tags = useMemo(() => ({ ...known, initiatives }), [initiatives, known]);
  const pickInitiative = (picked: InboxInitiative) => setInitiative(picked.id);
  const titleHash = useHashtagPicker({ text: title, setText: setTitle, fieldRef: titleRef, tags, onPick: pickInitiative, bareEscapeDismisses: true });
  const notesHash = useHashtagPicker({ text: notes, setText: setNotes, fieldRef: notesRef, tags, onPick: pickInitiative, bareEscapeDismisses: true });
  useEffect(() => titleRef.current?.focus(), []);
  const projectRow = projects.find((p) => p.id === project) ?? null;
  const words = { id: cardId, title: title.replace(/\s+/g, ' ').trim(), notes: notes.trim() || null, prs: [], refs: splitRefs(links).flatMap((ref) => parseInboxCardRef(ref) ?? []) };
  const untitled = () => {
    if (words.title) return false;
    setError('Give the card a title.');
    titleRef.current?.focus();
    return true;
  };
  const submit = async (agent: CardAgent | null, trust: GiveTrust | null = null) => {
    if (busy || untitled()) return;
    if (!agent && !project) return setError('A card needs a project: an agent’s first message makes one.');
    setBusy(true);
    setError(null);
    const failed = await onCreate({ title: words.title, notes: words.notes, refs: splitRefs(links), lane, project, agent, trust, initiative });
    setBusy(false);
    if (failed) setError(failed);
  };
  const dialog = () => titleRef.current?.closest<HTMLElement>('dialog') ?? null;

  return (
    <Modal labelledBy={`ib-ncd-t-${uid}`} testId="new-card" onClose={onClose} ownKeys className={`ib-ncd${phone ? ' ib-ncd-phone' : ''}`}>
      <form
        className="ib-ncd-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(null);
        }}
      >
        <div className="ib-ncd-head">
          {phone && (
            <button type="button" className="ib-ncd-bar" onClick={onClose}>
              Cancel
            </button>
          )}
          <h2 id={`ib-ncd-t-${uid}`}>New card</h2>
          {phone ? (
            <button type="submit" className="ib-ncd-bar ib-strong" disabled={busy} data-new-card-add="">
              Add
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
              placeholder="Notes (optional)"
              value={notes}
              onChange={(event) => {
                setNotes(event.target.value);
                notesHash.onSelect();
              }}
              onSelect={notesHash.onSelect}
              onKeyDown={(event) => {
                if (notesHash.onKeyDown(event)) event.stopPropagation();
              }}
              role={notesHash.menu ? 'combobox' : undefined}
              aria-expanded={notesHash.menu ? true : undefined}
              aria-controls={notesHash.menu ? `ib-ncd-hash-n-${uid}` : undefined}
              aria-activedescendant={notesHash.menu?.activeIndex != null ? `ib-ncd-hash-n-${uid}-option-${notesHash.menu.activeIndex}` : undefined}
              data-new-card-notes=""
            />
          </div>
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
        </div>
        <div className="ib-ncd-row">
          <span className="ib-ncd-l">In</span>
          <ProjectPicker projects={projects} project={projectRow} home={home} onPick={setProject} />
          {initiativeName && (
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
        {error && (
          <p className="ib-error ib-ncd-err" role="alert" data-new-card-error="">
            {error}
          </p>
        )}
        <div className="ib-ncd-foot" ref={footRef}>
          <ColumnPicker lane={column} onPick={setLane} />
          <span className="ib-bsp" />
          {!phone && (
            <button type="button" className="ib-btn ib-ghost" onClick={onClose}>
              Cancel
            </button>
          )}
          <GiveButton words="Give to an agent" open={picker} onToggle={() => (picker ? setPicker(false) : untitled() || setPicker(true))} />
          {!phone && (
            <button type="submit" className="ib-btn ib-pri" disabled={busy} data-new-card-add="">
              Add to {column.name}
            </button>
          )}
          <GiveList
            open={picker}
            words={words}
            from={null}
            project={projectRow}
            places={places}
            machines={allMachines}
            sessions={sessions}
            home={home}
            phone={phone}
            host={dialog()}
            onClose={() => setPicker(false)}
            onGive={(agent, trust) => {
              setPicker(false);
              void submit(agent, trust);
            }}
          />
        </div>
      </form>
    </Modal>
  );
}

/** The column the card goes in, at the dialog's foot: it opens upward. */
function ColumnPicker({ lane, onPick }: { lane: BoardColumnsLayout['columns'][number]; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const layout = useBoardLayout();
  return (
    <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
      <Menu.Trigger className="ib-cp-tobtn ib-ncd-col" aria-label={`Column: ${lane.name}. Change`} data-new-card-column={lane.id}>
        <StatusMark column={lane.counts_as} tone={lane.color} size={15} />
        <span dir="auto">{lane.name}</span>
        <Icon name="chevD" size={14} />
      </Menu.Trigger>
      <Menu.Portal container={dialogElement()}>
        <Menu.Positioner className="ib-pm-pos" side="top" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm" aria-label="Column">
            <Menu.RadioGroup value={lane.id} onValueChange={onPick} aria-label="Column">
              {layout.columns.map((c) => (
                <Menu.RadioItem key={c.id} value={c.id} closeOnClick className="ib-pmi" label={c.name} data-new-card-lane={c.id}>
                  <StatusMark column={c.counts_as} tone={c.color} size={15} />
                  {c.name}
                  {c.id === lane.id && <Icon name="check" size={15} className="ib-pmi-check" />}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

const dialogElement = () => (typeof document === 'undefined' ? undefined : (document.querySelector<HTMLElement>('dialog[data-dialog="new-card"]') ?? undefined));

/** The project a card goes in: a menu of the sidebar's projects. */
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
      <Menu.Portal container={dialogElement()}>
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
