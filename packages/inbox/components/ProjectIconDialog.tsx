import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../icons';
import { Modal } from './Updates';
import { HUES, LetterMark, hueOf, useRowMarks } from '../letterMarks';
import { PROJECT_GLYPHS, glyphOf } from '../projectGlyphs';
import { defaultPictureUrl, hasSetPicture, knownLook, type ProjectLook } from '../projectPictures';
import { GITHUB_PICTURES_LABEL, REPO_LOGO_LABEL } from '../rowsControls';
import { OWN_LABEL } from '../agents/FaceFan';
import { USE_THIS_ICON } from '../agents/SelectedIcon';

/** What the grid has chosen: the project's letters, a glyph, or the person's own picture. */
type Choice = { kind: 'letters' } | { kind: 'glyph'; name: string } | { kind: 'own' };

/**
 * The look a pick keeps (the server's `look`): none for the first tile on the project's own colour, so a project brought
 * back is exactly as it was before any pick (its letters, or the repo's logo or GitHub picture a switch shows).
 */
export function lookOfPick(projectId: string, hue: number, choice: Choice): ProjectLook | null {
  if (choice.kind === 'glyph') return { hue, glyph: choice.name };
  return hue === hueOf(projectId) ? null : { hue };
}

/**
 * Set icon… (the project's ⋯ menu, while Settings → Rows shows project marks; ProjectRow.tsx): the Inbox's own dialog
 * (`Modal`: a native modal, Escape and a click outside close it, focus goes back to ⋯), as the agent icon dialog.
 * The eight letter-mark colours, then the project's default mark (its letters; on its own colour, the picture a
 * picture switch shows when there is one), the Pierre glyphs (projectGlyphs.tsx) and "Your own…"
 * (the system's file picker, as Set picture… was: the picked picture is kept at once). Picking a colour or a tile
 * changes only the dialog's preview; "Use this icon" keeps it and closes. No shortcut: its keys are the dialog's own,
 * and the grid's arrow keys move between its tiles.
 */
export function ProjectIconDialog({ projectId, name, picture, onLook, onOwn, onClose, backTo }: { projectId: string; name: string; picture: string | null; onLook: (look: ProjectLook | null) => Promise<boolean>; onOwn: () => void; onClose: () => void; backTo: () => HTMLElement | null }) {
  const uid = useId();
  const kept = hasSetPicture(projectId) ? null : knownLook(projectId);
  const [hue, setHue] = useState(kept?.hue ?? hueOf(projectId));
  const [choice, setChoice] = useState<Choice>(() => (hasSetPicture(projectId) ? { kind: 'own' } : glyphOf(kept?.glyph) ? { kind: 'glyph', name: kept!.glyph! } : { kind: 'letters' }));
  const [saving, setSaving] = useState(false);
  const own = choice.kind === 'own';
  const Glyph = choice.kind === 'glyph' ? (glyphOf(choice.name)?.Art ?? null) : null;
  // The first tile on the project's own colour keeps no look: the project's default mark, the repo's logo or GitHub
  // picture when a switch is on and there is one (as the sidebar then draws it), else its letters.
  const { marks, pictures } = useRowMarks();
  const fallback = hue === hueOf(projectId) && pictures ? defaultPictureUrl(projectId, marks) : null;
  const [fallbackShown, setFallbackShown] = useState<string | null>(null);
  const firstLabel = fallback && fallbackShown === fallback ? (marks.logo && marks.github ? 'Default' : marks.logo ? REPO_LOGO_LABEL : GITHUB_PICTURES_LABEL) : 'Letters';
  const preview = (size: 16 | 24 | 30) => <LetterMark name={name} seed={projectId} size={size} solid hue={own ? undefined : hue} glyph={Glyph} picture={own ? picture : choice.kind === 'letters' ? fallback : null} />;
  const keep = async () => {
    if (own) return onClose();
    setSaving(true);
    const done = await onLook(lookOfPick(projectId, hue, choice));
    setSaving(false);
    if (done) onClose();
  };
  const onGridKey = (event: KeyboardEvent<HTMLElement>) => {
    const columns = Math.max(1, getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').filter(Boolean).length);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
    if (!step) return;
    const cells = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
    const at = cells.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    cells[Math.max(0, Math.min(cells.length - 1, at + step))]?.focus();
  };
  const tile = (key: string, label: string, on: boolean, onPress: () => void, art: ReactNode) => (
    <button key={key} type="button" role="radio" aria-checked={on} aria-label={label} title={label} className="ib-pgi-t" data-project-glyph={key} onClick={onPress}>
      {art}
    </button>
  );
  return (
    <Modal labelledBy={`${uid}-t`} testId="project-icon" onClose={onClose} ownKeys initialFocus=".ib-pgi-t[aria-checked='true']" fallbackFocus={backTo} className="ib-agi ib-pgi">
      <div className="ib-dlg-head ib-agi-head">
        <span className="ib-agi-mark" data-project-icon-now={projectId}>
          {preview(30)}
        </span>
        <h2 id={`${uid}-t`} dir="auto">
          {name}
        </h2>
        <button type="button" className="ib-btn ib-ghost ib-icon ib-agi-x" aria-label="Close" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div className="ib-agi-body ib-pgi-body">
        <span className="ib-pgi-l" id={`${uid}-c`}>
          Color
        </span>
        <div className="ib-pgi-sw" role="radiogroup" aria-labelledby={`${uid}-c`} onKeyDown={onGridKey}>
          {Array.from({ length: HUES }, (_, i) => (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={!own && hue === i}
              aria-label={`Color ${i + 1}`}
              className="ib-pgi-swb ib-lm"
              data-hue={i}
              data-solid=""
              data-project-hue={i}
              onClick={() => {
                setHue(i);
                // A colour is for the letters or a glyph: from "Your own…" it goes back to the letters.
                if (own) setChoice({ kind: 'letters' });
              }}
            >
              {!own && hue === i && <Icon name="check" size={14} />}
            </button>
          ))}
        </div>
        <span className="ib-pgi-l" id={`${uid}-i`}>
          Icon
        </span>
        <div className="ib-pgi-scroll">
          <div className="ib-pgi-g" role="radiogroup" aria-labelledby={`${uid}-i`} onKeyDown={onGridKey}>
            {tile('letters', firstLabel, choice.kind === 'letters', () => setChoice({ kind: 'letters' }), <LetterMark name={name} seed={projectId} size={30} solid hue={hue} picture={fallback} onPicture={(shown) => setFallbackShown(shown ? fallback : null)} />)}
            {PROJECT_GLYPHS.map((glyph) =>
              tile(glyph.name, glyph.label, choice.kind === 'glyph' && choice.name === glyph.name, () => setChoice({ kind: 'glyph', name: glyph.name }), <LetterMark name={name} seed={projectId} size={30} solid hue={hue} glyph={glyph.Art} />),
            )}
            {tile(
              'own',
              OWN_LABEL,
              own,
              () => {
                if (picture && !own) setChoice({ kind: 'own' });
                else onOwn();
              },
              picture ? <LetterMark name={name} seed={projectId} size={30} solid picture={picture} /> : (
                <span className="ib-pgi-own">
                  <Icon name="photo" size={18} />
                </span>
              ),
            )}
          </div>
        </div>
      </div>
      <div className="ib-pgi-foot">
        <span className="ib-agi-sel-sizes" aria-hidden="true">
          <span className="ib-agi-sel-at" data-size="24">
            {preview(24)}
            <span dir="auto">{name}</span>
          </span>
          <span className="ib-agi-sel-at" data-size="16">
            {preview(16)}
            <span dir="auto">{name}</span>
          </span>
        </span>
        <button type="button" className="ib-btn ib-pri ib-pgi-use" data-use-icon="" disabled={saving} aria-busy={saving || undefined} onClick={() => void keep()}>
          {USE_THIS_ICON}
        </button>
      </div>
    </Modal>
  );
}
