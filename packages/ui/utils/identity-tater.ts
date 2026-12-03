/**
 * Identity registration: puts the full `unique-username-generator` dictionary
 * into the generator slot in `./generateIdentity`.
 *
 * Every Plannotator entry (`packages/editor/App.tsx`, `packages/review-editor/App.tsx`)
 * imports this module for its side effect, which keeps Plannotator's tater
 * names byte-identical to before: same library, same config, same call. A host
 * that wants the full dictionary without its own identity provider imports it
 * too:
 *
 *   import '@plannotator/ui/utils/identity-tater';
 *
 * A host that provides `identityProvider` never calls the generator and should
 * NOT import this, so the word lists stay out of its bundle.
 *
 * The word lists live in `./identity-dictionary`, a separate chunk:
 *
 * - No stored name yet (a first run): this module waits for the chunk before
 *   it finishes evaluating (top-level await), so the first render-time
 *   settings read still mints its name from the full dictionary, as before.
 * - A stored name (every later open): the stored name is used. (`configStore`
 *   still evaluates the default once and discards it; that call now uses the
 *   built-in pool.) The chunk loads when the page is idle and is then ready
 *   for "regenerate". Creating the word lists costs about 35 ms of main-thread
 *   time on a typical laptop, so this keeps it out of the time before the
 *   first paint.
 *
 * If the chunk fails to load, names come from the built-in pool and the app
 * still renders (see `loadTaterDictionary`).
 *
 * This module uses top-level await, so a host that imports it needs a bundler
 * target that supports it (ES2022 or later).
 */
import {
  fallbackIdentityGenerator,
  getIdentityGenerator,
  setIdentityGenerator,
  type IdentityGenerator,
} from './generateIdentity';
import { storage } from './storage';

/** The storage key `config/settings.ts` keeps the display name under. */
const IDENTITY_KEY = 'plannotator-identity';

type DictionaryModule = { generateTaterIdentity: IdentityGenerator };

const importDictionary = (): Promise<DictionaryModule> => import('./identity-dictionary');

/**
 * Load the dictionary chunk and register its generator. A generator a host
 * installed in the meantime (`configurePlannotatorUI({ identityGenerator })`)
 * is kept. The module loader keeps a loaded chunk, so it is fetched once.
 *
 * Never rejects. If the chunk fails to load (a dropped connection, a server
 * that went away, version skew), names stay on the built-in pool, this
 * resolves to `undefined`, and no failed promise is kept here, so a later call
 * asks for the chunk again. The app still renders: the top-level await below
 * cannot throw.
 *
 * `load` is for tests.
 */
export async function loadTaterDictionary(
  load: () => Promise<DictionaryModule> = importDictionary,
): Promise<IdentityGenerator | undefined> {
  let generateTaterIdentity: IdentityGenerator;
  try {
    ({ generateTaterIdentity } = await load());
  } catch {
    return undefined;
  }
  if (getIdentityGenerator() === fallbackIdentityGenerator) {
    setIdentityGenerator(generateTaterIdentity);
  }
  return generateTaterIdentity;
}

function whenIdle(run: () => void): void {
  if (typeof window === 'undefined') {
    run();
  } else if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 5000 });
  } else {
    setTimeout(run, 2000);
  }
}

function hasStoredName(): boolean {
  try {
    return Boolean(storage.getItem(IDENTITY_KEY));
  } catch {
    return false;
  }
}

if (hasStoredName()) {
  whenIdle(() => void loadTaterDictionary());
} else {
  await loadTaterDictionary();
}
