/**
 * The try link: one page holding the window, opened on Review, and the recording its live frame runs on. The frame
 * is built here from this page's own code, so the link carries the window once.
 */
const page = window as unknown as {
  __liveCode?: { js: string; css: string };
  __liveRecording: { inner?: unknown };
  __liveFrame?: (hash: string) => string;
};

if (page.__liveRecording.inner) {
  // A frame asks for its code once it is listening: nothing of it has to be written into markup.
  page.__liveFrame = (hash) => `<!DOCTYPE html><html lang="en" data-frame-colors="theme"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"></head><body class="overflow-hidden overscroll-none antialiased"><div id="root" class="h-full overflow-hidden"></div><script>
window.__liveHash = ${JSON.stringify(hash).replace(/</g, '\\u003c')};
addEventListener('message', (event) => {
  if (event.source !== parent || event.data?.type !== 'live:code') return;
  window.__liveRecording = event.data.recording;
  const style = document.createElement('style');
  style.textContent = event.data.css;
  document.head.append(style);
  const script = document.createElement('script');
  script.type = 'module';
  script.textContent = event.data.js;
  document.body.append(script);
}, { once: true });
parent.postMessage({ type: 'live:ready' }, '*');
</script></body></html>`;
  window.addEventListener('message', (event) => {
    if (event.data?.type !== 'live:ready' || !page.__liveCode) return;
    (event.source as Window).postMessage({ type: 'live:code', ...page.__liveCode, recording: page.__liveRecording.inner }, '*');
  });
  // Open on Review, where the card is.
  const open = setInterval(() => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Coordinator view"] button')].find((b) => b.textContent?.startsWith('Review'));
    if (!button) return;
    clearInterval(open);
    if (button.getAttribute('aria-pressed') !== 'true') button.click();
  }, 200);
}
