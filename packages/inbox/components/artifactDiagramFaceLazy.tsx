import { useEffect, useState, type ComponentProps } from 'react';
import { lazyPart, warmLater } from '../lazyParts';
import type { ArtifactDiagramFace as Face } from './ArtifactDiagramFace';

const face = lazyPart<ComponentProps<typeof Face>>(() => import('./ArtifactDiagramFace').then((mod) => ({ default: mod.ArtifactDiagramFace })));
warmLater(face.preload);

/**
 * A diagram file's face (ArtifactDiagramFace.tsx, with the diagram renderer) from its own chunk: the tile keeps its typed
 * face until the chunk is in, as it does while the engine draws, and when it cannot arrive.
 */
export function ArtifactDiagramFace(props: ComponentProps<typeof Face>) {
  const [ready, setReady] = useState(face.isLoaded);
  useEffect(() => {
    if (ready) return;
    let live = true;
    face.preload().then(
      () => live && setReady(true),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [ready]);
  return ready ? <face.Part {...props} /> : <>{props.fallback}</>;
}
