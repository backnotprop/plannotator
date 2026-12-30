import { createContext, useContext, useState } from 'react';
import { Tip } from './Tip';

const sizes = ['mini', 'standard', 'large'] as const;
export type ArtifactSize = typeof sizes[number];
export const ArtifactSizeContext = createContext<ArtifactSize>('standard');
export const useGridSize = () => useContext(ArtifactSizeContext);

const preference = 'plannotator-inbox-artifact-size';

export function useArtifactSize(wall = false) {
  const [size, setSize] = useState<ArtifactSize>(() => {
    try {
      const saved = localStorage.getItem(preference);
      if (saved === 'mini' || saved === 'standard' || saved === 'large') return saved;
      if (wall && localStorage.getItem('plannotator-inbox-artifacts-wall-size') === 'large') return 'large';
    } catch {
      // Storage may be disabled.
    }
    return 'standard';
  });
  const pick = (next: ArtifactSize) => {
    setSize(next);
    try {
      localStorage.setItem(preference, next);
    } catch {
      // Still works for this view.
    }
  };
  return { size, pick };
}

export function ArtifactSizes({ size, pick }: ReturnType<typeof useArtifactSize>) {
  return (
    <div className="ib-wall-size" role="group" aria-label="Artifact size">
      {sizes.map((value, index) => {
        const label = ['Mini', 'Standard', 'Large'][index]!;
        const side = 4 - index;
        const step = 16 / side;
        return (
          <Tip key={value} content={label}>
            <button type="button" className="ib-wall-sizeb" aria-label={label} aria-pressed={size === value} data-on={size === value ? '' : undefined} data-artifact-size={value} onClick={() => pick(value)}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                {Array.from({ length: side * side }, (_, i) => (
                  <rect key={i} x={(i % side + 0.13) * step} y={(Math.floor(i / side) + 0.13) * step} width={step * 0.74} height={step * 0.74} rx={step * 0.17} />
                ))}
              </svg>
            </button>
          </Tip>
        );
      })}
    </div>
  );
}
