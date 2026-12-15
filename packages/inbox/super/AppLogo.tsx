/**
 * A Composio app's own logo, everywhere an app shows (owner: "Why is there a globe on these?"): the server's cached
 * logo (`…/sources/composio/toolkits/:slug/logo`, composioApps.ts), drawn over a letter tile (the name's first letter
 * on a colour taken from the slug, so an app keeps its colour everywhere). The box is fixed: the tile shows until the
 * image is ready, so nothing moves while a logo loads; an app with no logo, or a logo that fails, keeps the tile.
 * Never a globe or any generic icon.
 */
import { useEffect, useRef, useState } from 'react';
import { composioLogoUrl } from './composioApps';

// What the window has learned per logo address (an app on one computer) this session: a logo that drew (drawn at once next time) or failed (not asked again until the app list is read again).
const drawn = new Set<string>();
const missing = new Set<string>();

/** The app list was read again (the dialog opened): a logo that failed before is asked for once more. */
export const forgetMissingLogos = (): void => missing.clear();

/** A stable hue for a slug (the same app, the same colour, in every place it shows). */
export const appHue = (slug: string): number => {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return h % 360;
};

/** The tile's letter: the name's first letter or digit, else the slug's. */
const letterOf = (name: string | null | undefined, slug: string): string => {
  const word = `${name ?? ''}${slug}`.match(/[\p{L}\p{N}]/u);
  return word ? word[0]!.toUpperCase() : '';
};

/** Only the tile: a source the window has no logo for (no slug to ask with). */
export function LetterTile({ seed, name, size = 16 }: { seed: string; name?: string | null; size?: number }) {
  return (
    <span className="sp-applogo" style={{ width: size, height: size, ['--sp-hue' as string]: appHue(seed), fontSize: Math.round(size * 0.6) }} data-super-letter={letterOf(name, seed)}>
      <span className="sp-applogo-l" aria-hidden="true">
        {letterOf(name, seed)}
      </span>
    </span>
  );
}

/**
 * An app's mark. `logo`: false when the app list already says the app has none (no request is made); left out, the
 * window asks the route and keeps the tile if it answers nothing.
 */
export function AppLogo({ slug, name, size = 16, logo }: { slug: string; name?: string | null; size?: number; logo?: boolean }) {
  // Learned per logo address: the same app on another computer is that computer's to draw or not.
  const src = composioLogoUrl(slug);
  const ask = logo !== false && !missing.has(src);
  const [ready, setReady] = useState(() => drawn.has(src));
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    // An image the browser already holds can finish before React listens.
    const el = img.current;
    if (el?.complete && el.naturalWidth > 0) {
      drawn.add(src);
      setReady(true);
    }
  }, [src]);
  return (
    <span className={`sp-applogo${ready ? ' sp-ready' : ''}`} style={{ width: size, height: size, ['--sp-hue' as string]: appHue(slug), fontSize: Math.round(size * 0.6) }} data-super-app-mark={slug} data-super-letter={ready ? undefined : letterOf(name, slug)}>
      {!ready && (
        <span className="sp-applogo-l" aria-hidden="true">
          {letterOf(name, slug)}
        </span>
      )}
      {ask && !failed && (
        <img
          ref={img}
          className="sp-applogo-i"
          src={src}
          width={size}
          height={size}
          alt=""
          draggable={false}
          onLoad={() => {
            drawn.add(src);
            setReady(true);
          }}
          onError={() => {
            missing.add(src);
            setFailed(true);
            setReady(false);
          }}
        />
      )}
    </span>
  );
}
