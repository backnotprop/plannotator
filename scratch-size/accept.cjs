// What Accept-Encoding does Chromium send to a plain-http loopback page and its scripts?
const http = require("node:http");
const { chromium } = require("/w/node_modules/@playwright/test");
const seen = [];
const srv = http.createServer((q, r) => { seen.push(`${q.headers.host} ${q.url}: ${q.headers["accept-encoding"]}`); r.setHeader("content-type", q.url.endsWith(".js") ? "text/javascript" : "text/html"); r.end(q.url.endsWith(".js") ? "1" : '<script type="module" src="/a.js"></script>'); });
srv.listen(0, "127.0.0.1", async () => {
  const port = srv.address().port; const b = await chromium.launch();
  const p = await b.newPage();
  for (const h of ["127.0.0.1", "localhost"]) await p.goto(`http://${h}:${port}/`, { waitUntil: "load" });
  console.log(seen.join("\n")); await b.close(); srv.close();
});
