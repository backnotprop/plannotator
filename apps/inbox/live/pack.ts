/**
 * The built preview (vite.live.config.ts) and its recording as one file under the Inbox's 8 MB page limit: script,
 * styles and recording gzipped, unpacked in the frame by the browser itself.
 */
import { gzipSync } from 'node:zlib';

export function pack(built: string, recording: unknown): string {
  const open = built.indexOf('<script type="module"');
  const start = built.indexOf('>', open) + 1;
  const end = built.indexOf('</script>', start);
  const styleOpen = built.indexOf('<style', end);
  const styleStart = built.indexOf('>', styleOpen) + 1;
  const css = built.slice(styleStart, built.indexOf('</style>', styleStart));
  if (open < 0 || styleOpen < 0) throw new Error('pack: not a single-file build');
  const data = gzipSync(JSON.stringify({ js: built.slice(start, end), css, recording }), { level: 9 }).toString('base64');
  return `<!DOCTYPE html>
<html lang="en" data-frame-colors="theme"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><title>Live preview</title></head>
<body class="overflow-hidden overscroll-none antialiased"><div id="root" class="h-full overflow-hidden"></div>
<script>(async () => {
  const bytes = Uint8Array.from(atob('${data}'), (c) => c.charCodeAt(0));
  const { js, css, recording } = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  window.__liveRecording = recording;
  window.__liveCode = { js, css };
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  const script = document.createElement('script');
  script.type = 'module';
  script.textContent = js;
  document.body.append(script);
})();</script></body></html>`;
}
