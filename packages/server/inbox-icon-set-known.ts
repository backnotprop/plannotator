/**
 * The sets plannotator.ai's pointer offers (apps/marketing/public/assets/icon-sets/v1/index.json), known before it is
 * read: Sets lists them from the first moment, and still lists them when the pointer cannot be read (offline, a
 * firewall), with the reason and Try again, rather than leaving them out with no word. Only for the default pointer;
 * no picture and no name of an icon is here. inbox-icon-sets-known.test.ts keeps this equal to the site's file.
 */

export interface KnownIconSet {
  id: string;
  name: string;
  count: number;
  manifest: string;
}

export const KNOWN_DEFAULT_ICON_SETS: readonly KnownIconSet[] = [
  { id: "pokemon", name: "Pokémon", count: 1025, manifest: "https://plannotator.ai/assets/icon-sets/v1/pokemon.json" },
];
