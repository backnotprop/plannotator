// Node 24: what `tailscale serve` is to the window: HTTPS that offers h2, forwarded over HTTP/1.1, with a round trip of --rtt ms.
import { readFileSync } from "node:fs";
import { createSecureServer } from "node:http2";
import { Agent, request } from "node:http";

const [target, dir, rtt, h1] = process.argv.slice(2) as [string, string, string, string?];
const half = Number(rtt) / 2;
const to = new URL(target);
const agent = new Agent({ keepAlive: true });
const later = (fn: () => void) => void setTimeout(fn, half);
const server = createSecureServer({ key: readFileSync(`${dir}/key.pem`), cert: readFileSync(`${dir}/cert.pem`), allowHTTP1: true, ...(h1 ? { ALPNProtocols: ["http/1.1"] } : {}) }, (req, res) => {
  const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !name.startsWith(":") && name !== "connection"));
  headers.host = `localhost:${to.port}`;
  if (headers.origin) headers.origin = `http://localhost:${to.port}`;
  if (headers.referer) headers.referer = `${to.origin}/`;
  const body: Buffer[] = [];
  req.on("data", (chunk: Buffer) => body.push(chunk));
  req.on("end", () => later(() => {
    const up = request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers, agent }, (answer) => {
      const back = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !["connection", "keep-alive", "transfer-encoding"].includes(name)));
      later(() => { if (!res.destroyed) { res.writeHead(answer.statusCode!, back as never); (res as unknown as { flushHeaders?: () => void }).flushHeaders?.(); } });
      answer.on("data", (chunk) => later(() => void (!res.destroyed && res.write(chunk))));
      answer.on("end", () => later(() => void (!res.destroyed && res.end())));
      answer.on("error", () => res.destroy());
    });
    up.on("error", () => res.destroy());
    res.on("close", () => up.destroy());
    up.end(Buffer.concat(body));
  }));
});
server.listen(0, "127.0.0.1", () => console.log((server.address() as { port: number }).port));
