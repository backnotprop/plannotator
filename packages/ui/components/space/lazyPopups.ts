import { useEffect, useState } from "react";

type Popups = typeof import("./popups");

let loaded: Popups | undefined;
let pending: Promise<Popups | undefined> | undefined;

const load = () =>
  (pending ??= import("./popups").then(
    (module) => (loaded = module),
    () => (pending = undefined),
  ));

const whenIdle = (run: () => void) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 2000 });

    return () => {
      cancelIdleCallback(id);
    };
  }

  const id = setTimeout(run, 1);

  return () => {
    clearTimeout(id);
  };
};

/**
 * The people card and the link menu (Base UI) load after the space has drawn,
 * so a first open draws without them: `warm()` on intent, `get()` resolves
 * when loaded (undefined if the load failed; a later call tries again).
 */
export const spacePopups = {
  warm: () => {
    void load();
  },
  get: load,
};

/** The popups module once loaded; asks for it while idle after the first draw. */
export const useSpacePopups = () => {
  const [shown, setShown] = useState(loaded);

  useEffect(() => {
    if (shown !== undefined) return undefined;

    let alive = true;
    const show = () => {
      void load().then((module) => {
        if (alive && module !== undefined) setShown(module);
      });
    };
    const stop = whenIdle(show);

    return () => {
      alive = false;
      stop();
    };
  }, [shown]);

  const ask = () => {
    void load().then((module) => {
      if (module !== undefined) setShown(module);
    });
  };

  return { popups: shown, ask };
};
