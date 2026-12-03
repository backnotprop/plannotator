/**
 * The full `unique-username-generator` dictionary behind Plannotator's tater
 * names. Only `./identity-tater` imports this module, through a dynamic
 * import, so the word lists ride their own chunk instead of every entry.
 *
 * Import nothing here (types aside) that lives in the entry chunk: the entry
 * awaits this chunk at the top level, so the two would wait on each other and
 * the page would stay blank.
 */
import { uniqueUsernameGenerator, adjectives, nouns } from 'unique-username-generator';
import type { IdentityGenerator } from './generateIdentity';

/** The dictionary generator Plannotator has always used. */
export const generateTaterIdentity: IdentityGenerator = () => {
  // Use a unique separator to split adjective from noun, avoiding issues
  // with compound words that contain hyphens (e.g., "behind-the-scenes")
  const generated = uniqueUsernameGenerator({
    dictionaries: [adjectives, nouns],
    separator: '|||',
    style: 'lowerCase',
    randomDigits: 0,
    length: 50, // Prevent word truncation (default is too short)
  });

  const [adjective, noun] = generated.split('|||');
  return `${adjective}-${noun}-tater`;
};
