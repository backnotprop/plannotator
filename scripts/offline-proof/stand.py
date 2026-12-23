import http.server, json, os, sys
TAG = os.environ.get("STAND_TAG", "v0.2.0")
log = open(sys.argv[1], "a")
class H(http.server.BaseHTTPRequestHandler):
    def _do(self):
        n = int(self.headers.get("content-length") or 0); self.rfile.read(n)
        log.write(f"{self.command} {self.path}\n"); log.flush()
        if self.path.startswith("/releases/latest"):
            b = json.dumps({"tag_name": TAG, "html_url": f"http://127.0.0.1:8443/releases/tag/{TAG}", "body": "notes"}).encode(); self.send_response(200); self.send_header("content-type", "application/json")
        else:
            b = b"{}"; self.send_response(200); self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    do_GET = do_POST = do_PUT = do_HEAD = _do
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", 8443), H).serve_forever()
