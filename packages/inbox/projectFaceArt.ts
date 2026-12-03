/**
 * How a project's icon from the agents' icons (`look.face`, Set icon… → Sets, or a picture an agent animated for it)
 * is drawn in its mark (letterMarks.tsx `LetterMark`): its address and how its set draws (agents/iconSets.ts). A
 * one-colour set's icon is a mask in the mark's colour, as a glyph is; any other is a picture, never markup.
 */
import { isInboxOwnFace, isInboxSetFace, inboxSetFaceParts } from '@plannotator/core/inbox-types';
import { setIconSrc, setLookOf, useIconSetsVersion } from './agents/iconSets';
import { ownIconSrc } from './agents/ownIcons';
import { projectFaceUrl } from './projectPictures';

export interface ProjectFaceArt {
  src: string;
  /** A one-colour set's icon: drawn as a mask in the mark's colour. */
  mono: boolean;
  /** A pixel set's icon: drawn with hard pixels. */
  pixel: boolean;
}

const stillOnly = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function artOf(face: string, src: string): ProjectFaceArt {
  const look = isInboxSetFace(face) ? setLookOf(inboxSetFaceParts(face).set) : null;
  return { src, mono: !!look?.mono, pixel: !!look?.pixelated };
}

/** A kept face, as the project's machine serves it: what every mark of the project draws. */
export function useProjectFaceArt(projectId: string, face: string | null, moving: boolean): ProjectFaceArt | null {
  // A fetched set's look arrives with the sets' read: the mark redraws then.
  useIconSetsVersion();
  if (!face) return null;
  return artOf(face, projectFaceUrl(projectId, face, !moving || stillOnly()));
}

/** A face picked in Set icon… and not kept yet: drawn from this Inbox's own sets and pictures (its preview). */
export function usePreviewFaceArt(face: string | null): ProjectFaceArt | null {
  useIconSetsVersion();
  if (!face) return null;
  if (isInboxSetFace(face)) {
    const { set, icon } = inboxSetFaceParts(face);
    return artOf(face, setIconSrc(set, icon));
  }
  return isInboxOwnFace(face) ? artOf(face, ownIconSrc(face, true)) : null;
}
