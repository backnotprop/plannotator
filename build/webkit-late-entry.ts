/**
 * WebKit draws nothing of a page while its module script downloads, so on a slow connection the person's background
 * waited for the whole entry script. In WebKit alone, a first visit from another machine starts that script after the
 * page's first frame. On the Inbox's own computer there is no slow download to hide, only the frame's 35 ms to lose.
 * The script sits right before the entry tag and, there, opens an inert script element that swallows the tag; the
 * tag itself is the build's own, so every other browser and every reader of the page sees it unchanged.
 *
 * It asks for Apple's name because no feature tells how a browser schedules its first frame. Once this entry script
 * has loaded it is in the browser's cache (`/assets/*` is immutable) and the tag runs as written, as it does in a
 * hidden page, which draws no frames. `visibilitychange` and the timer start it when frames stop coming.
 */
export function withLateEntryInWebKit(html: string, src: string): string {
  const tag = `<script type="module" crossorigin src="${src}"></script>`;
  if (html.split(tag).length !== 2) throw new Error(`webkit-late-entry: expected one ${tag}`);
  return html.replace(tag, () => `${lateEntryScript(src)}\n    ${tag}`);
}

function lateEntryScript(src: string): string {
  return `<script>(function(){
if(!/^Apple/.test(navigator.vendor)||/^(localhost|127\\.0\\.0\\.1|\\[::1\\])$/.test(location.hostname))return;
var d=document,src=${JSON.stringify(src)},mark="plannotator-entry-loaded",started=false;
d.addEventListener("load",function(e){if(e.target.getAttribute("src")===src)try{localStorage.setItem(mark,src)}catch(_){}},true);
try{if(localStorage.getItem(mark)===src)return}catch(_){}
if(d.visibilityState!=="visible")return;
function start(){if(started)return;started=true;var s=d.createElement("script");s.type="module";s.crossOrigin="";s.setAttribute("src",src);d.head.append(s)}
d.addEventListener("visibilitychange",start);
d.addEventListener("DOMContentLoaded",function(){requestAnimationFrame(function(){requestAnimationFrame(start)});setTimeout(start,250)});
d.write('<script type="text/plain">');
})()</script>`;
}
