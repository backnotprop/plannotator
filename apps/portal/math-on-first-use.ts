/**
 * Stands in for `@plannotator/ui/utils/math-eager` in the share portal's build
 * (see `lazyPartsPlugin` in ./vite.config.ts). Registering nothing leaves math
 * to `@plannotator/ui/utils/math`'s own loader, which fetches KaTeX on the
 * first math in a document, so a shared plan with no math never downloads it.
 */
export {};
