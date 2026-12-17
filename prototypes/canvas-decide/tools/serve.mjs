import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
export function serve() {
  return new Promise((res) => { const s = createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(readFileSync('dist/canvas-decide.html')); }); s.listen(0, () => res({ url: `http://127.0.0.1:${s.address().port}/`, close: () => s.close() })); });
}
export const ARGS = ['--enable-features=CanvasDrawElement', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'];
