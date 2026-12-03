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
 * - A stored name (every later open): the name is read from storage and the
 *   generator is not called, so the chunk loads when the page is idle. It is
 *   then ready for "regenerate". Creating the word lists costs about 35 ms of
 *   main-thread time on a typical laptop on every open, before the first paint.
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

let chunk: Promise<IdentityGenerator> | undefined;

/**
 * Load the dictionary chunk once and register its generator. A generator a
 * host installed in the meantime (`configurePlannotatorUI({ identityGenerator })`)
 * is kept.
 */
export async function loadTaterDictionary(): Promise<IdentityGenerator> {
  chunk ??= import('./identity-dictionary').then((m) => m.generateTaterIdentity);
  const generateTaterIdentity = await chunk;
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
