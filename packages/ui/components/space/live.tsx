import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

type Effects = typeof import("./liveEffects");

let loaded: Effects | undefined;
let pending: Promise<Effects | undefined> | undefined;

const load = () =>
  (pending ??= import("./liveEffects").then(
    (module) => (loaded = module),
    () => (pending = undefined),
  ));

/**
 * The live drawing loads on demand. `warm()` when an agent starts reading or
 * writing, so it is ready before the first live tab or card draws; `get()`
 * resolves when it has loaded (undefined if the load failed, and a later call
 * tries again). Until then, and after a failed load, live parts show their
 * words without the drawing. `recolor()` after switching the theme below
 * <html> (a change on <html> itself, or of the system's colour scheme, is seen).
 */
export const spaceLiveEffects = {
  warm: () => {
    void load();
  },
  get: load,
  recolor: () => {
    loaded?.recolor();
  },
};

const useEffects = (enabled: boolean) => {
  const [shown, setShown] = useState(loaded);

  useEffect(() => {
    if (shown !== undefined || !enabled) return;

    let alive = true;

    void load().then((module) => {
      if (alive && module !== undefined) setShown(module);
    });

    return () => {
      alive = false;
    };
  }, [shown, enabled]);

  return shown;
};

/** An agent's live mark in place of `children` while `live`. */
export const SpaceLiveIcon = ({ live, size, children }: { live: boolean; size: 12 | 16; children: ReactNode }) => {
  const fx = useEffects(live);

  return live && fx !== undefined ? <fx.LiveDots size={size} /> : children;
};

/**
 * A name that sweeps once each time `pulse` goes up (a write); `pulse` is
 * undefined while nobody works on it. The parent must be positioned.
 */
export const SpaceLiveName = ({
  pulse,
  className,
  dir,
  children,
}: {
  pulse: number | undefined;
  className: string;
  dir?: "auto" | undefined;
  children: string;
}) => {
  const fx = useEffects(pulse !== undefined);
  const name = useRef<HTMLSpanElement>(null);
  const layer = useRef<HTMLSpanElement>(null);
  const seen = useRef(pulse);

  useLayoutEffect(() => {
    if (pulse === undefined) seen.current = undefined;

    if (fx === undefined || pulse === undefined || pulse <= (seen.current ?? 0)) return;

    seen.current = pulse;

    if (name.current !== null && layer.current !== null) fx.decodeName(name.current, layer.current);
  }, [fx, pulse]);

  return (
    <>
      <span ref={name} dir={dir} className={className}>
        {children}
      </span>
      {fx !== undefined && pulse !== undefined && <fx.NameLayer layer={layer} />}
    </>
  );
};

/** The live drawing for a part that is live: undefined while it isn't, or until it has loaded. */
export const useSpaceLiveEffects = useEffects;
