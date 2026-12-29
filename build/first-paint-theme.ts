import { BUILT_IN_THEME_IDS, builtInThemeModeSupport } from '../packages/core/theme-file';
import { SAVED_THEME_GLOBAL, THEMES_TAG } from '../packages/shared/theme-files';

const drawing = (half: 'light' | 'dark') => BUILT_IN_THEME_IDS.filter((id) => ['both', `${half}-only`].includes(builtInThemeModeSupport(id)!));

/**
 * Puts the person's theme classes on <html> before the body exists, so the page's own stylesheet gives the empty
 * page their background. It holds no colour. The choice is made as ThemeProvider makes it (config.json, which the
 * server writes into the page, then the cookies, then `defaultMode`, the app's own `defaultTheme`);
 * tests/e2e/inbox-first-paint.spec.ts keeps the two equal. config.json's values go into the cookies here, as configStore.init
 * does later, so the app's first render on a browser new to this address does not draw the default theme in between.
 * Unless this tab was already given the same values: then the cookies had them, and a cookie that differs is a choice
 * made since whose save had not landed when the page was asked for (a reload right after a switch).
 */
export function firstPaintThemeScript(defaultMode: 'system' | 'dark'): string {
  return `<script>(function(){try{
var d=document,h=d.documentElement,s=window.${SAVED_THEME_GLOBAL}||{},own=window.__PLANNOTATOR_CUSTOM_THEMES__||[],built=${JSON.stringify({ light: drawing('light'), dark: drawing('dark') })};
function saved(k){var m=d.cookie.match("(?:^|; )"+k+"=([^;]*)");try{return m?decodeURIComponent(m[1]):""}catch(e){return ""}}
function mode(m){return /^(light|dark|system)$/.test(m)?m:""}
function draws(id,f){return built[f].indexOf(id)>=0||own.some(function(t){return t.id===id&&(t.modeSupport==="both"||t.modeSupport===f+"-only")})}
var given=JSON.stringify(s),again=false;try{again=sessionStorage.getItem("plannotator-theme-given")===given;sessionStorage.setItem("plannotator-theme-given",given)}catch(e){}
function first(a,b){return again?b||a:a||b}
var m=first(mode(s.mode),mode(saved("plannotator-theme")))||"${defaultMode}",f=m==="system"?(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"):m;
function drawn(id){return draws(id,f)?id:""}
var id=first(drawn(s[f]),drawn(saved("plannotator-"+f+"-theme")))||drawn(saved("plannotator-color-theme"))||"plannotator";
h.classList.add("theme-"+id);if(f==="light")h.classList.add("light");
if(h.style.colorScheme)h.style.colorScheme=f;
if(!again)[["plannotator-theme",mode(s.mode)],["plannotator-light-theme",draws(s.light,"light")&&s.light],["plannotator-dark-theme",draws(s.dark,"dark")&&s.dark]].forEach(function(c){if(c[1]&&saved(c[0])!==c[1])d.cookie=c[0]+"="+encodeURIComponent(c[1])+"; path=/; max-age=31536000; SameSite=Lax"});
}catch(e){}})()</script>`;
}

/** The built page with that script right after its themes tag, where the server writes the person's own themes and choice. */
export function withFirstPaintTheme(html: string, defaultMode: 'system' | 'dark'): string {
  if (!THEMES_TAG.test(html)) throw new Error('first-paint-theme: index.html has no /plannotator-themes.js tag');
  return html.replace(THEMES_TAG, (tag) => `${tag}${firstPaintThemeScript(defaultMode)}`);
}
