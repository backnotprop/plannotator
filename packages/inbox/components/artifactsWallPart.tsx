import { pressPart } from '../lazyParts';

/** The Artifacts wall (ArtifactsWall.tsx), its own chunk: warmed once the window settles, drawn when its page opens. */
export const ArtifactsWall = pressPart(() => import('./ArtifactsWall').then((mod) => ({ default: mod.ArtifactsWall })));
