import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../icons';
import { Modal } from './Updates';
import { HUES, LetterMark, hueOf, useRowMarks } from '../letterMarks';
import { PROJECT_GLYPHS, glyphOf } from '../projectGlyphs';
import { defaultPictureUrl, hasSetPicture, knownLook, type ProjectLook } from '../projectPictures';
import { OWN_LABEL, SETS_LABEL } from '../agents/FaceFan';
import { USE_THIS_ICON } from '../agents/SelectedIcon';
import { SetsBody } from '../agents/SetsBody';
import { AnimateIt } from '../agents/AnimateIt';
import { isSetFace } from '../agents/iconSets';
import type { AgentFace } from '../agents/faceChoices';
import { usePreviewFaceArt } from '../projectFaceArt';

/**
 * What the dialog has chosen: the project's letters, a glyph, the person's own picture, or an icon from the agents'
 * icons (`face`: a set's icon, or a picture an agent animated for the project).
 */
type Choice = { kind: 'letters' } | { kind: 'glyph'; name: string } | { kind: 'own' } | { kind: 'face'; face: string };
type Place = 'icon' | 'sets';

/**
 * The look a pick keeps (the server's `look`): none for the first tile on the project's own colour, so a project brought
 * back is exactly as it was before any pick (its letters, or the repo's logo or GitHub picture a switch shows).
 */
export function lookOfPick(projectId: string, hue: number, choice: Choice): ProjectLook | null {
  if (choice.kind === 'glyph') return { hue, glyph: choice.name };
  if (choice.kind === 'face') return { hue, face: choice.face };
  return hue === hueOf(projectId) ? null : { hue };
}

const sameLook = (a: ProjectLook | null, b: ProjectLook | null) => a?.hue === b?.hue && a?.glyph === b?.glyph && a?.face === b?.face;

/**
 * Set icon… (the project's ⋯ menu, while Settings → Rows shows project marks; ProjectRow.tsx): the Inbox's own dialog
 * (`Modal`: a native modal, Escape and a click outside close it, focus goes back to ⋯), as the agent icon dialog.
 * The eight letter-mark colours, then the project's default mark (its letters; on its own colour, the picture a
 * picture switch shows when there is one), the Pierre glyphs (projectGlyphs.tsx) and "Your own…"
 * (the system's file picker, as Set picture… was: the picked picture is kept at once). Picking a colour or a tile
 * changes only the dialog's preview; "Use this icon" keeps it and closes. No shortcut: its keys are the dialog's own,
 * and the grid's arrow keys move between its tiles.
 *
 * "Sets" (the head's switch, as the agent icon dialog's): the agents' icon sets (agents/SetsBody.tsx), whose pick is the
 * project's icon as it is an agent's (`face`). With a set's icon or a picture an agent animated chosen, the foot offers
 * "Animate it" (agents/AnimateIt.tsx, for this project: it keeps the pick first), or "Use the original" for an animated one.
 */
export function ProjectIconDialog({ projectId, root = null, name, picture, onLook, onOwn, onClose, backTo }: { projectId: string; root?: string | null; name: string; picture: string | null; onLook: (look: ProjectLook | null) => Promise<boolean>; onOwn: () => void; onClose: () => void; backTo: () => HTMLElement | null }) {
  const uid = useId();
  const kept = hasSetPicture(projectId) ? null : knownLook(projectId);
  const [hue, setHue] = useState(kept?.hue ?? hueOf(projectId));
  const [choice, setChoice] = useState<Choice>(() => (hasSetPicture(projectId) ? { kind: 'own' } : kept?.face ? { kind: 'face', face: kept.face } : glyphOf(kept?.glyph) ? { kind: 'glyph', name: kept!.glyph! } : { kind: 'letters' }));
  const [place, setPlace] = useState<Place>(() => (kept?.face && isSetFace(kept.face) ? 'sets' : 'icon'));
  const [saving, setSaving] = useState(false);
  // On a touch screen the sets' search is not focused as the dialog opens (its keyboard would cover the icons), as in the agent dialog.
  const [touch] = useState(() => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const own = choice.kind === 'own';
  const face = choice.kind === 'face' ? choice.face : null;
  // A picture an agent animated for the project: in "Your own…"'s tile, as the project's own picture.
  const animated = face && !isSetFace(face) ? face : null;
  const keptAnimated = kept?.face && !isSetFace(kept.face) ? kept.face : null;
  const faceArt = usePreviewFaceArt(face);
  const keptAnimatedArt = usePreviewFaceArt(keptAnimated);
  const Glyph = choice.kind === 'glyph' ? (glyphOf(choice.name)?.Art ?? null) : null;
  // The first tile on the project's own colour keeps no look: the project's default mark, the repo's logo or GitHub
  // picture when a switch is on and there is one (as the sidebar then draws it), else its letters.
  const { marks, pictures } = useRowMarks();
  const fallback = hue === hueOf(projectId) && pictures ? defaultPictureUrl(projectId, marks) : null;
  const [fallbackShown, setFallbackShown] = useState<string | null>(null);
  const firstLabel = fallback && fallbackShown === fallback ? 'Default' : 'Letters';
  const preview = (size: 16 | 24 | 30) => <LetterMark key={face ?? ''} name={name} seed={projectId} size={size} solid hue={own ? undefined : hue} glyph={Glyph} face={faceArt} picture={own ? picture : choice.kind === 'letters' ? fallback : null} />;
  const keep = async () => {
    if (own) return onClose();
    setSaving(true);
    const done = await onLook(lookOfPick(projectId, hue, choice));
    setSaving(false);
    if (done) onClose();
  };
  // "Animate it" keeps a previewed pick first (its hand-back is taken only while the project shows it).
  const keepFirst = () => (sameLook(lookOfPick(projectId, hue, choice), kept) ? true : onLook(lookOfPick(projectId, hue, choice)));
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
    <Modal labelledBy={`${uid}-t`} testId="project-icon" onClose={onClose} ownKeys initialFocus={place === 'sets' ? (touch ? "[data-pgi-place='sets']" : '.am-sets-q') : ".ib-pgi-t[aria-checked='true']"} fallbackFocus={backTo} className="ib-agi ib-pgi">
      <div className="ib-dlg-head ib-agi-head">
        <span className="ib-agi-mark" data-project-icon-now={projectId}>
          {preview(30)}
        </span>
        <h2 id={`${uid}-t`} dir="auto">
          {name}
        </h2>
        <div className="ib-seg" role="tablist" aria-labelledby={`${uid}-t`}>
          {(
            [
              ['icon', 'Icon'],
              ['sets', SETS_LABEL],
            ] as const
          ).map(([id, label]) => (
            <button key={id} id={`${uid}-${id}`} type="button" role="tab" className="ib-seg-o" data-on={place === id ? '' : undefined} aria-selected={place === id} data-pgi-place={id} onClick={() => setPlace(id)}>
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="ib-btn ib-ghost ib-icon ib-agi-x" aria-label="Close" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      {place === 'sets' ? (
        <div className="ib-agi-body ib-pgi-body" role="tabpanel" aria-labelledby={`${uid}-sets`}>
          <SetsBody face={(face ?? 'agent') as AgentFace} onPick={(next) => setChoice({ kind: 'face', face: next })} />
        </div>
      ) : (
      <div className="ib-agi-body ib-pgi-body" role="tabpanel" aria-labelledby={`${uid}-icon`}>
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
        <div className="ib-pgi-scroll">
          <div className="ib-pgi-g" role="radiogroup" aria-labelledby={`${uid}-icon`} onKeyDown={onGridKey}>
            {tile('letters', firstLabel, choice.kind === 'letters', () => setChoice({ kind: 'letters' }), <LetterMark name={name} seed={projectId} size={30} solid hue={hue} picture={fallback} onPicture={(shown) => setFallbackShown(shown ? fallback : null)} />)}
            {PROJECT_GLYPHS.map((glyph) =>
              tile(glyph.name, glyph.label, choice.kind === 'glyph' && choice.name === glyph.name, () => setChoice({ kind: 'glyph', name: glyph.name }), <LetterMark name={name} seed={projectId} size={30} solid hue={hue} glyph={glyph.Art} />),
            )}
            {tile(
              'own',
              OWN_LABEL,
              own || (!!animated && animated === keptAnimated),
              () => {
                if (own || (animated && animated === keptAnimated)) onOwn();
                else if (picture) setChoice({ kind: 'own' });
                else if (keptAnimated) setChoice({ kind: 'face', face: keptAnimated });
                else onOwn();
              },
              picture || keptAnimatedArt ? <LetterMark name={name} seed={projectId} size={30} solid picture={picture} face={picture ? null : keptAnimatedArt} /> : (
                <span className="ib-pgi-own">
                  <Icon name="photo" size={18} />
                </span>
              ),
            )}
          </div>
        </div>
      </div>
      )}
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
        {face && <AnimateIt key={face} project={{ id: projectId, root, name, keep: (back) => onLook({ hue, face: back }) }} face={face as AgentFace} onDone={onClose} beforeStart={keepFirst} compact />}
        <button type="button" className="ib-btn ib-pri ib-pgi-use" data-use-icon="" disabled={saving} aria-busy={saving || undefined} onClick={() => void keep()}>
          {USE_THIS_ICON}
        </button>
      </div>
    </Modal>
  );
}
