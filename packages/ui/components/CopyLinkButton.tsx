/**
 * Copy link: the quiet icon that puts a pull request's or an issue's address on the clipboard, the same on its hover
 * card, on its card in a message and on a thread's list of pull requests. The host's class places it; the icon turns
 * to a check and its tooltip says "Copied" for a moment, on a touch screen too.
 */
import { useEffect, useRef, useState } from 'react';
import { copyTextToClipboard } from '../utils/clipboard';
import { Tip } from './inbox-thread/Tip';

const FEEDBACK_MS = 1600;
/** The tooltip has faded by then. */
const FADED_MS = 400;
const COPY_PATH = 'M16.5 8.25V6a2.25 2.25 0 0 0-2.25-2.25H6A2.25 2.25 0 0 0 3.75 6v8.25A2.25 2.25 0 0 0 6 16.5h2.25m8.25-8.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-7.5A2.25 2.25 0 0 1 8.25 18v-1.5m8.25-8.25h-6a2.25 2.25 0 0 0-2.25 2.25v6';

export function CopyLinkButton({ url, of, className }: { url: string; /** What the link names, for a screen reader ("#12"). */ of?: string; className: string }) {
  const [said, setSaid] = useState<'Copied' | "Couldn't copy" | null>(null);
  /** What the tooltip fades out with: the longer "Copy link" back before it is gone reaches past a phone's edge. */
  const [fading, setFading] = useState<typeof said>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The address on screen: a copy that answers for another one, or after the button is gone, says nothing. */
  const current = useRef<string | null>(null);
  useEffect(() => {
    current.current = url;
    setSaid(null);
    setFading(null);
    return () => {
      current.current = null;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [url]);
  const copy = async () => {
    const ok = await copyTextToClipboard(url);
    if (current.current !== url) return;
    const words = ok ? 'Copied' : "Couldn't copy";
    setSaid(words);
    setFading(words);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setSaid(null);
      timer.current = setTimeout(() => setFading(null), FADED_MS);
    }, FEEDBACK_MS);
  };
  return (
    <>
      <Tip content={fading ?? 'Copy link'} open={said !== null}>
        <button type="button" className={className} aria-label={of ? `Copy link to ${of}` : 'Copy link'} onClick={() => void copy()} data-copy-link={said === null ? '' : said === 'Copied' ? 'copied' : 'failed'}>
          {/* Its own strokes: the Inbox's `Icon` takes them from the Inbox's stylesheet, which plan and code review don't load. */}
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={said === 'Copied' ? 'm4.5 12.75 6 6 9-13.5' : COPY_PATH} />
          </svg>
        </button>
      </Tip>
      <span className="sr-only" role="status">
        {said}
      </span>
    </>
  );
}
