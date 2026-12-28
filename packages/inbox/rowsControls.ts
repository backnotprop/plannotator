/**
 * Settings → Rows' controls as data (approval "inbox-rows-settings-page", 2026-11-10): each control's words, the
 * options it reads (`get`) and the change one of its choices makes (`set`), the four looks to start from, and the
 * words of a change ("Spacing → Compact"). No DOM here: the page (components/RowsSettings.tsx) draws these, and
 * rowsControls.test.ts proves over them that every stored look reads into the controls and writes back the same.
 *
 * The controls add no rule of their own. A choice is a change handed to `lookWithChange` (listLook.ts), which settles
 * rivals exactly as before, and the stored names are core's (`INBOX_ROWS_OPTIONS`), unchanged but for `hidePulls`.
 */
import { LIST_LOOK_DEFAULT, LIST_LOOK_KEYS, LIST_LOOK_OFF, lookMarks, lookWithChange, markStyleLook, marksWhatLook, type ListLook, type ListLookKey, type MarkStyle, type MarksWhat } from './listLook';

export type RowsControlId = 'spacing' | 'preview' | 'first' | 'time' | 'needs' | 'agents' | 'project' | 'pulls' | 'newer' | 'boldAll' | 'pill' | 'dividers' | 'timeAt' | 'badges' | 'shape' | 'logo' | 'github' | 'computerNames' | 'doing';

/** A control's value: a segmented choice's id, a switch's on or off, or null for a choice with none picked. */
export type RowsControlValue = string | boolean | null;

interface ControlBase {
  id: RowsControlId;
  label: string;
  /** Words under the label: only what the list cannot show, or a side effect of the look as it stands. */
  desc?: (look: ListLook) => string | undefined;
  /** The stored options this control reads and writes; no other control touches them (the picture switches aside). */
  keys: readonly ListLookKey[];
}
export interface RowsSegControl extends ControlBase {
  kind: 'seg';
  choices: readonly { id: string; label: string }[];
  get: (look: ListLook) => string | null;
  set: (value: string, look: ListLook) => Partial<ListLook>;
}
export interface RowsSwitchControl extends ControlBase {
  kind: 'switch';
  get: (look: ListLook) => boolean;
  set: (on: boolean, look: ListLook) => Partial<ListLook>;
}
export type RowsControl = RowsSegControl | RowsSwitchControl;

const seg = (control: Omit<RowsSegControl, 'kind'>): RowsSegControl => ({ kind: 'seg', ...control });
/** A switch that is on while its option is. */
const onSwitch = (id: RowsControlId, key: ListLookKey, label: string, desc?: string): RowsSwitchControl => ({ kind: 'switch', id, label, keys: [key], desc: desc ? () => desc : undefined, get: (look) => look[key], set: (on) => ({ [key]: on }) });
/** A switch that shows a part: on while its `hide…` option is off. */
const showSwitch = (id: RowsControlId, key: ListLookKey, label: string, desc?: string): RowsSwitchControl => ({ kind: 'switch', id, label, keys: [key], desc: desc ? () => desc : undefined, get: (look) => !look[key], set: (on) => ({ [key]: !on }) });

/** The first screen: nine choices over eleven options. */
export const ROWS_MAIN_CONTROLS: readonly RowsControl[] = [
  seg({
    id: 'spacing',
    label: 'Spacing',
    keys: ['compact', 'roomy'],
    desc: (look) => (look.compact ? 'Project and name share the first line' : undefined),
    choices: [
      { id: 'compact', label: 'Compact' },
      { id: 'comfortable', label: 'Comfortable' },
      { id: 'roomy', label: 'Roomy' },
    ],
    get: (look) => (look.compact ? 'compact' : look.roomy ? 'roomy' : 'comfortable'),
    set: (value) => ({ compact: value === 'compact', roomy: value === 'roomy' }),
  }),
  seg({
    id: 'preview',
    label: 'Grey line under the name',
    keys: ['hidePreview', 'previewTwo'],
    choices: [
      { id: 'none', label: 'None' },
      { id: 'one', label: '1 line' },
      { id: 'two', label: '2 lines' },
    ],
    get: (look) => (look.hidePreview ? 'none' : look.previewTwo ? 'two' : 'one'),
    set: (value) => ({ hidePreview: value === 'none', previewTwo: value === 'two' }),
  }),
  seg({
    id: 'first',
    label: 'First on the row',
    keys: ['titleFirst', 'projectPicture'],
    choices: [
      { id: 'project', label: 'Project' },
      { id: 'name', label: 'Thread name' },
    ],
    get: (look) => (look.titleFirst ? 'name' : 'project'),
    set: (value) => ({ titleFirst: value === 'name', projectPicture: value === 'name' }),
  }),
  seg({
    id: 'time',
    label: 'Time',
    keys: ['relativeTime'],
    choices: [
      { id: 'clock', label: '9:12 PM' },
      { id: 'relative', label: '10m ago' },
    ],
    get: (look) => (look.relativeTime ? 'relative' : 'clock'),
    set: (value) => ({ relativeTime: value === 'relative' }),
  }),
  seg({
    id: 'needs',
    label: 'When a thread needs you',
    keys: ['statusMark'],
    choices: [
      { id: 'count', label: 'Question count' },
      { id: 'mark', label: 'One mark' },
    ],
    get: (look) => (look.statusMark ? 'mark' : 'count'),
    set: (value) => ({ statusMark: value === 'mark' }),
  }),
  // Agent icons (approval "inbox-generated-agent-icons"): once a switch (show or hide), now one three-way choice.
  // "From the project name" also changes the Agents list and threads; a face picked for one agent stays.
  seg({
    id: 'agents',
    label: 'Agent icons',
    keys: ['hideAgents', 'agentProjectIcons'],
    desc: (look) => {
      const project = look.agentProjectIcons && !look.hideAgents;
      if (look.projectPicture) return project ? "In the Agents list, threads and one project's list. A face picked for one agent stays." : "On rows, only in one project's list";
      return project ? 'Also the Agents list and threads. A face picked for one agent stays.' : undefined;
    },
    choices: [
      { id: 'own', label: "Each agent's own" },
      { id: 'project', label: 'From the project name' },
      { id: 'hidden', label: 'Hidden' },
    ],
    get: (look) => (look.hideAgents ? 'hidden' : look.agentProjectIcons ? 'project' : 'own'),
    set: (value) => ({ hideAgents: value === 'hidden', agentProjectIcons: value === 'project' }),
  }),
  showSwitch('project', 'hideProject', 'Project name'),
  showSwitch('pulls', 'hidePulls', 'Pull requests', 'Their state at the end of the row'),
  onSwitch('doing', 'agentDoing', 'What the agent is doing', 'Working, or what it waits on'),
];

/** Under "More choices": ten choices over the other thirteen options. */
export const ROWS_MORE_CONTROLS: readonly RowsControl[] = [
  seg({
    id: 'newer',
    label: 'New threads',
    keys: ['smallNames', 'unreadDot'],
    choices: [
      { id: 'larger', label: 'Bigger name' },
      { id: 'bold', label: 'Bold name' },
      { id: 'dot', label: 'Dot' },
    ],
    get: (look) => (look.unreadDot ? 'dot' : look.smallNames ? 'bold' : 'larger'),
    set: (value) => ({ smallNames: value !== 'larger', unreadDot: value === 'dot' }),
  }),
  onSwitch('boldAll', 'boldNames', 'Every thread name in bold', 'Read ones too'),
  onSwitch('pill', 'highlight', 'Thread name in a grey pill'),
  onSwitch('dividers', 'dividers', 'Lines between rows'),
  seg({
    id: 'timeAt',
    label: 'Where the time sits',
    keys: ['timeBelow'],
    desc: (look) => (look.compact ? 'Only on rows that are not Compact' : undefined),
    choices: [
      { id: 'top', label: 'Top right' },
      { id: 'below', label: 'Under the row' },
    ],
    get: (look) => (look.timeBelow ? 'below' : 'top'),
    set: (value) => ({ timeBelow: value === 'below' }),
  }),
  seg({
    id: 'badges',
    label: 'Letter badges',
    keys: ['marksThreads', 'marksProjects'],
    // Smaller than "Big", the rows' own project picture stands where a project badge would.
    desc: (look) => (look.projectPicture && lookMarks(look).style !== 'avatar' && look.marksProjects ? 'Projects show in the sidebar and on the Board' : undefined),
    choices: [
      { id: 'off', label: 'Off' },
      { id: 'threads', label: 'Threads' },
      { id: 'projects', label: 'Projects' },
      { id: 'both', label: 'Both' },
    ],
    get: (look) => lookMarks(look).what,
    set: (value) => marksWhatLook(value as MarksWhat),
  }),
  // Nothing is picked while badges are off (core drops the shape then); picking one turns thread badges on.
  seg({
    id: 'shape',
    label: 'Badge shape',
    keys: ['markInline', 'markDot'],
    desc: (look) => (lookMarks(look).what === 'off' ? 'Picking one turns thread badges on' : undefined),
    choices: [
      { id: 'avatar', label: 'Big, at the left' },
      { id: 'inline', label: 'Small, in the line' },
      { id: 'dot', label: 'A dot' },
    ],
    get: (look) => (lookMarks(look).what === 'off' ? null : lookMarks(look).style),
    set: (value, look) => markStyleLook(value as MarkStyle, look),
  }),
  onSwitch('logo', 'repoLogo', 'Repo logo on project badges', 'Stays on this computer'),
  onSwitch('github', 'githubPictures', 'GitHub pictures on project badges', 'Asks GitHub once a week'),
  // The owner, 2026-12-01: "Computer names on projects", on by default (today's look); off keeps a computer's name
  // only where two projects share a name (`projectMachineLabels`).
  showSwitch('computerNames', 'hideMachineNames', 'Computer names on projects', 'When off, only on projects that share a name'),
];

export const ROWS_CONTROLS: readonly RowsControl[] = [...ROWS_MAIN_CONTROLS, ...ROWS_MORE_CONTROLS];

/** The look after one choice on the page: the control's change, rivals settled by `lookWithChange` as ever. */
export function lookWithChoice(look: ListLook, control: RowsControl, value: string | boolean): ListLook {
  return lookWithChange(look, control.kind === 'switch' ? control.set(value === true, look) : control.set(String(value), look));
}

/** Every control's value for a look: what the page shows as picked. */
export function rowsControlValues(look: ListLook): Record<RowsControlId, RowsControlValue> {
  return Object.fromEntries(ROWS_CONTROLS.map((control) => [control.id, control.get(look)])) as Record<RowsControlId, RowsControlValue>;
}

/** The look a set of control values makes, each applied as a click on its control would (null: none picked, no click). */
export function lookFromControlValues(values: Readonly<Record<RowsControlId, RowsControlValue>>): ListLook {
  let look = LIST_LOOK_OFF;
  for (const control of ROWS_CONTROLS) {
    const value = values[control.id];
    if (value !== null) look = lookWithChoice(look, control, value);
  }
  return look;
}

export type RowsPreset = 'balanced' | 'dense' | 'minimal' | 'detailed';

/**
 * The looks to start from, each whole. Balanced is the defaults. Minimal and Detailed are exactly what they were
 * before this page (approvals "inbox-rows-dialog" and "inbox-letter-marks"). Dense is new with it: two lines a row,
 * relative times, lines between rows and one mark for a thread that needs you. A look that matches none has none
 * pressed.
 */
export const ROWS_PRESETS: readonly { id: RowsPreset; label: string; look: ListLook }[] = [
  { id: 'balanced', label: 'Balanced', look: LIST_LOOK_DEFAULT },
  { id: 'dense', label: 'Dense', look: { ...LIST_LOOK_OFF, compact: true, smallNames: true, relativeTime: true, dividers: true, statusMark: true } },
  // Minimal (approval "inbox-rows-dialog", round 7b): the two-line title-first row, no preview, no dot, clock times.
  { id: 'minimal', label: 'Minimal', look: { ...LIST_LOOK_DEFAULT, hidePreview: true } },
  // Detailed (approval "inbox-letter-marks"): letter badges on, both kinds as the big one, the repo's logo on.
  { id: 'detailed', label: 'Detailed', look: { ...LIST_LOOK_OFF, roomy: true, previewTwo: true, marksThreads: true, marksProjects: true, repoLogo: true } },
];

export function rowsPreset(look: ListLook): RowsPreset | null {
  return ROWS_PRESETS.find((preset) => LIST_LOOK_KEYS.every((key) => preset.look[key] === look[key]))?.id ?? null;
}

/** A control's value in the change line's words: a choice's label, "on" or "off". */
function valueWords(control: RowsControl, look: ListLook): string {
  if (control.kind === 'switch') return control.get(look) ? 'on' : 'off';
  const value = control.get(look);
  return control.choices.find((choice) => choice.id === value)?.label ?? 'off';
}

/** The controls whose value differs between two looks, in the page's order. */
export function rowsChangedControls(before: ListLook, after: ListLook): RowsControl[] {
  return ROWS_CONTROLS.filter((control) => control.get(before) !== control.get(after));
}

/** A change in the page's words, one part per control that moved: "Spacing → Compact". */
export function rowsChangeWords(before: ListLook, after: ListLook): string[] {
  return rowsChangedControls(before, after).map((control) => `${control.label} → ${valueWords(control, after)}`);
}
