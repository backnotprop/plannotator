import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
const dir = 'node_modules/@fontsource-variable/inter/files/';
const f = readdirSync(dir).find((n) => /inter-latin-wght-normal\.woff2$/.test(n));
const b64 = readFileSync(dir + f).toString('base64');
const face = `@font-face{font-family:Inter;src:url(data:font/woff2;base64,${b64}) format("woff2");font-weight:100 900;font-style:normal;font-display:block}`;
const html = readFileSync('src/index.html', 'utf8').replace('/*@INTER@*/', () => face);
mkdirSync('dist', { recursive: true }); writeFileSync('dist/canvas-decide.html', html);
console.log('built', html.length, 'bytes, font', f);
