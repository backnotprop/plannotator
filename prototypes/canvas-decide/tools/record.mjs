import { chromium } from 'playwright';
import { mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import { serve, ARGS } from './serve.mjs';
const [W, H, DSF, name, mode] = [+(process.env.W || 1900), +(process.env.H || 1000), +(process.env.DSF || 1), process.env.NAME || 'desk', process.env.MODE || 'drawable'];
const srv = await serve();
const browser = await chromium.launch({ args: ARGS });
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DSF, isMobile: name === 'phone', hasTouch: name === 'phone', colorScheme: 'dark' });
const p = await ctx.newPage();
p.on('pageerror', (e) => console.log('pageerror', e.message));
await p.goto(srv.url + `?record=1&mode=${mode}`);
await p.waitForFunction(() => window.__cd && document.fonts.status === 'loaded');
await p.waitForTimeout(500);
const dir = `out/frames-${name}`; rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
let f = 0; const FPS = 60;
const frame = async () => { await p.evaluate((m) => window.__cd.step(m), 1000 / FPS); await p.screenshot({ path: `${dir}/${String(f++).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 88 }); };
const hold = async (s) => { for (let i = 0; i < Math.round(s * FPS); i++) await frame(); };
const glide = async (x0, y0, x1, y1, s) => { const n = Math.round(s * FPS); for (let i = 1; i <= n; i++) { const t = i / n, e = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; await p.mouse.move(x0 + (x1 - x0) * e, y0 + (y1 - y0) * e); await frame(); } };
const rect = (key) => p.evaluate((k) => { const n = document.querySelector(`.panel[data-key="${k}"]`); if (!n) return null; return null; }, key);
let mx = W * 0.5, my = H * 0.6;
const moveTo = async (x, y, s = 0.5) => { await glide(mx, my, x, y, s); mx = x; my = y; };
const click = async () => { await p.mouse.down(); await frame(); await p.mouse.up(); };
const geo = await p.evaluate(() => window.__cd.geo ? window.__cd.geo() : null);
await hold(1.6);
const G = await p.evaluate(() => window.__cd.geo());
console.log('geo', JSON.stringify(G));
const c = (r, fx = 0.5, fy = 0.5) => [r.x + r.w * fx, r.y + r.h * fy];
// hover across the choices, then pick B by its words
await moveTo(...c(G.tile0, 0.5, 0.4), 0.7); await hold(0.4);
await moveTo(...c(G.tile1, 0.4, 0.4), 0.6); await hold(0.3);
await moveTo(...c(G.lab1, 0.3, 0.4), 0.4); await click(); await hold(0.7);
// open B's picture full screen, zoom with the wheel, drag to pan
await moveTo(...c(G.pic1, 0.6, 0.5), 0.5); await click(); await hold(1.0);
for (let i = 0; i < 14; i++) { await p.mouse.wheel(0, -60); await frame(); }
await hold(0.6);
await p.mouse.down(); await glide(mx, my, mx - 260, my - 120, 0.8); mx -= 260; my -= 120; await p.mouse.up(); await hold(0.6);
await p.keyboard.press('Escape'); await hold(1.0);
// Based on, full screen
await moveTo(...c(G.chip0), 0.6); await click(); await hold(1.3); await p.keyboard.press('Escape'); await hold(0.9);
// the card becomes its thread, and back
await moveTo(...c(G.tlink), 0.6); await click(); await hold(1.6);
for (let i = 0; i < 20; i++) { await p.mouse.wheel(0, -45); await frame(); } await hold(0.8);
for (let i = 0; i < 20; i++) { await p.mouse.wheel(0, 45); await frame(); } await hold(0.5);
await p.keyboard.press('Escape'); await hold(1.3);
// what waits: one dropdown
await p.click('#where', { noWaitAfter: true }); await hold(0.9);
await p.keyboard.press('Escape'); await hold(0.4);
// next
await p.keyboard.press('ArrowRight'); await hold(1.3);
await p.keyboard.press('ArrowRight'); await hold(1.0);
await p.keyboard.press('ArrowLeft'); await hold(1.0);
await p.keyboard.press('ArrowLeft'); await hold(0.8);
// answer: accept the pick
await p.keyboard.press('Enter'); await hold(1.8);
const mp4 = `out/canvas-decide-${name}.mp4`;
execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', `${dir}/%05d.jpg`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', mp4]);
console.log('video', mp4, f, 'frames');
await browser.close(); srv.close();
